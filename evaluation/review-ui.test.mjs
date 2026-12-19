// Exercise the actual page script against isolated DOM/storage fixtures. No
// personal browser state or real human annotations are used by these tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const template=readFileSync(new URL('./review-template.html',import.meta.url),'utf8');
const script=template.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const key='stay-focused-human-review:fixture';
const cases=[
  {id:'one',split:'development',metadata:{title:'AWS re:Invent keynote',channel:'AWS Events',description:''},source_url:'https://www.youtube.com/watch?v=aaaaaaaaaaa',surface:'watch',format_status:'unknown',format_evidence:null},
  {id:'two',split:'development',metadata:{title:'Today in the news',channel:'News',description:'News report'},source_url:'https://www.youtube.com/watch?v=bbbbbbbbbbb',surface:'watch',format_status:'unknown',format_evidence:null},
  {id:'three',split:'development',metadata:{title:'Code in 30 seconds',channel:'Tutorial',description:''},source_url:'https://www.youtube.com/watch?v=ccccccccccc',surface:'watch',format_status:'short',format_evidence:'youtube_reelWatchEndpoint'},
  {id:'four',split:'holdout',metadata:{title:'Unclear',channel:'Example',description:''},source_url:'https://www.youtube.com/watch?v=ddddddddddd',surface:'watch',format_status:'unknown',format_evidence:null}
];
for(const c of cases)c.video_id=c.source_url.split('v=')[1];
const suggestions=Object.fromEntries(cases.map((c,i)=>[c.id,{source:'local-review-rules-v3',policy_version:'youtube-focus-v3',source_type:i===0?'technical':'uncertain',topic_fit:i===0?'in_field':'uncertain',category:['conference_session','news','shorts','uncertain'][i],action:['allow','block','block','review'][i],reason:'Draft reason'}]));
class Element{
  constructor(){this.value='';this.checked=false;this.options=[];this.dataset={};this.textContent='';this.disabled=false;this.open=false;this.attributes={};this.children=[];this.tagName='DIV'}
  append(...children){for(const el of children){this.children.push(el);if(el.id)this.register?.(el);if(el.tagName==='OPTION'){this.options.push(el);if(!this.value)this.value=el.value}}}
  replaceChildren(...children){this.children=[];this.append(...children)}
  setAttribute(name,value){this.attributes[name]=value}
  click(){if(!this.disabled)this.onclick?.()}
  focus(){this.focused=true}
}
function page(storage=new Map()){
  const elements=new Map([...template.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  elements.forEach(el=>el.register=child=>elements.set(child.id,child));
  for(const value of ['pending','later','reviewed','all']){const option=new Element();option.tagName='OPTION';option.value=value;elements.get('queue').append(option)}
  elements.get('data').textContent=JSON.stringify({dataset_sha256:'fixture',cases,suggestions});
  const listeners={};
  let now=Date.parse('2026-09-30T00:00:00Z');
  class Clock extends Date{constructor(...args){super(...(args.length?args:[now]))}static now(){return now}}
  const context={Date:Clock,document:{getElementById:id=>elements.get(id),createElement:tag=>{const el=new Element();el.tagName=tag.toUpperCase();return el}},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},window:{addEventListener:(name,fn)=>listeners[name]=fn,scrollTo:()=>{}},URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:()=>{}},Blob:class{},setTimeout:()=>{},console};
  vm.runInNewContext(script,context);
  return {$:id=>elements.get(id),storage,state:()=>JSON.parse(storage.get(key)),change:(id,value)=>{elements.get(id).value=value;elements.get(id).onchange?.();elements.get(id).oninput?.()},click:(id,elapsed=500)=>{now+=elapsed;elements.get(id).click()},hide:()=>listeners.pagehide(),show:()=>listeners.pageshow(),key:(key,options={})=>{now+=options.elapsed??500;const event={key,target:{tagName:'BODY'},preventDefault(){this.prevented=true},...options};listeners.keydown(event);return event}};
}
const legacyReview={id:'one',annotation:{category:'conference_session',action:'allow',evidence:'video_viewed',reviewed_at:'2026-09-30T00:00:00Z'},format_status:'standard',format_evidence:'human_verified_source_format',privacy:{reviewed:true,redact_names:['Example Name']}};

test('legacy labels, name and privacy are preserved; resume at first unreviewed',()=>{
  const original=JSON.stringify({reviewer:'Human reviewer',reviews:{one:legacyReview}}),storage=new Map([[key,original]]),p=page(storage);
  assert.deepEqual(p.state().reviews.one,legacyReview);
  assert.equal(p.$('reviewer').value,'Human reviewer');
  assert.equal(p.$('case-meta').textContent,'two · development');
  assert.equal(storage.get(key+':before-assisted-review'),original);
  p.change('queue','all');
  assert.equal(p.$('evidence').value,'video_viewed');
  assert.equal(p.$('privacy').checked,true);
  assert.equal(p.$('names').value,'Example Name');
  assert.equal(p.state().exposures.one,undefined);
  assert.equal(p.$('recommendation-label').textContent,'Your saved decision · earlier policy');
});

test('prefilling and skipping never confirm a review',()=>{
  const p=page();
  assert.equal(p.$('category').value,'conference_session');
  assert.equal(p.$('decision').textContent,'Allow this video');
  assert.equal(p.$('evidence').value,'metadata_only');
  assert.equal(p.$('privacy').checked,false);
  p.click('skip');
  assert.deepEqual(p.state().reviews,{});
  assert.equal(p.$('category').value,'news');
});

test('one confirmation derives the decision, records suggestion and advances',()=>{
  const p=page();p.change('reviewer','Human reviewer');p.click('save');
  const a=p.state().reviews.one.annotation;
  assert.equal(a.action,'allow');assert.equal(a.category,'conference_session');
  assert.equal(a.evidence,'metadata_only');assert.equal(a.assistance.source,'local-review-rules-v3');
  assert.equal(a.policy_version,'youtube-focus-v3');assert.equal(a.topic_fit,'in_field');
  assert.equal(p.state().reviews.one.format_status,'unknown');
  assert.equal(p.state().reviews.one.privacy.reviewed,false);
  assert.equal(p.$('case-meta').textContent,'two · development');
  assert.match(p.$('counter').textContent,/1 \/ 4 confirmed/);
});

test('assisted workspace resumes the current draft across batches and preserves old reviews',()=>{
  const storage=new Map([[key,JSON.stringify({version:3,reviewer:'Human reviewer',reviews:{one:legacyReview},drafts:{four:{category:'news',evidence:'metadata_only',format_status:'unknown',privacy:{reviewed:false,redact_names:[]}}},position:{split:'holdout',id:'four'}})]]);
  let p=page(storage);
  assert.equal(p.$('split').value,'all');
  assert.equal(p.$('case-meta').textContent,'four · holdout');
  assert.equal(p.$('category').value,'news');
  assert.match(p.$('counter').textContent,/1 \/ 4 confirmed/);
  assert.deepEqual(p.state().reviews.one,legacyReview);
  p.click('save');p.click('undo');p=page(p.storage);
  assert.equal(p.$('split').value,'all');
  assert.equal(p.$('case-meta').textContent,'four · holdout');
  assert.equal(p.state().reviews.four,undefined);
});

test('corrections survive navigation and reload without becoming confirmed',()=>{
  let p=page();p.change('reviewer','Human reviewer');p.change('category','news');
  assert.equal(p.$('decision').textContent,'Block this video');
  p.click('next');p.click('previous');
  assert.equal(p.$('category').value,'news');
  p=page(p.storage);
  assert.equal(p.$('category').value,'news');assert.deepEqual(p.state().reviews,{});
  p.click('save');
  assert.equal(p.state().reviews.one.annotation.action,'block');
  assert.equal(p.state().reviews.one.annotation.assistance.category,'conference_session');
});

test('content-evidence choice does not carry over to the next video',()=>{
  const p=page();p.change('reviewer','Human reviewer');p.change('evidence','video_viewed');p.click('save');
  assert.equal(p.state().reviews.one.annotation.evidence,'video_viewed');
  assert.equal(p.$('evidence').value,'metadata_only');
});

test('known Short format is reused without falsely claiming human verification',()=>{
  const p=page();p.change('reviewer','Human reviewer');p.click('next');p.click('next');
  assert.equal(p.$('category').value,'shorts');assert.equal(p.$('category').disabled,true);
  p.click('save');
  const r=p.state().reviews.three;
  assert.equal(r.annotation.action,'block');assert.equal(r.annotation.evidence,'metadata_only');
  assert.equal(r.format_evidence,'youtube_reelWatchEndpoint');
});

test('export contains confirmations only and retains original review on edit',()=>{
  const p=page(new Map([[key,JSON.stringify({reviewer:'Human reviewer',reviews:{one:legacyReview}})]]));
  p.change('queue','all');p.change('category','news');p.click('save');p.change('category','entertainment');p.click('export');
  const data=JSON.parse(p.$('export-content').value);
  assert.equal(data.reviews.length,1);assert.equal(data.reviews[0].annotation.action,'block');
  assert.equal(data.history[0].annotation.action,'allow');assert.equal(data.reviews[0].privacy.reviewed,true);
  assert.equal(data.dataset_sha256,'fixture');
});

test('split and current position survive reload; evidence cannot claim a non-Short format check',()=>{
  let p=page();p.change('reviewer','Human reviewer');p.change('split','holdout');
  p=page(p.storage);assert.equal(p.$('case-meta').textContent,'four · holdout');
  p.change('evidence','format_verified');p.click('save');
  assert.deepEqual(p.state().reviews,{});assert.match(p.$('status').textContent,/only supports/);
});

test('one-click category buttons update decision without confirming',()=>{
  const p=page();p.click('choice-news');
  assert.equal(p.$('category').value,'news');assert.equal(p.$('decision').textContent,'Block this video');
  assert.equal(p.$('choice-news').attributes['aria-pressed'],'true');
  assert.equal(p.$('choice-conference_session').attributes['aria-pressed'],'false');
  assert.deepEqual(p.state().reviews,{});
});

test('deferred videos have a persistent queue and are not counted as reviews',()=>{
  let p=page();p.click('skip');
  assert.equal(p.state().deferred.one,true);assert.equal(p.$('case-meta').textContent,'two · development');
  p.change('queue','later');assert.equal(p.$('case-meta').textContent,'one · development');
  p=page(p.storage);assert.equal(p.$('queue').value,'later');assert.deepEqual(p.state().reviews,{});
  p.change('reviewer','Human reviewer');p.click('save');
  assert.equal(p.state().deferred.one,undefined);assert.equal(p.$('empty').hidden,false);
  assert.equal(p.$('save').disabled,true);
});

test('undo restores unconfirmed draft and original suggestion provenance across reload',()=>{
  let p=page();p.change('reviewer','Human reviewer');p.click('choice-news');p.click('save');
  p=page(p.storage);p.click('undo');
  assert.deepEqual(p.state().reviews,{});assert.equal(p.$('case-meta').textContent,'one · development');
  assert.equal(p.$('category').value,'news');assert.equal(p.$('undo').disabled,true);
  assert.equal(p.state().exposures.one.category,'conference_session');
  p.click('export');assert.equal(JSON.parse(p.$('export-content').value).reviews.length,0);
});

test('undo of an edit restores the original confirmed review and privacy',()=>{
  const p=page(new Map([[key,JSON.stringify({reviewer:'Human reviewer',reviews:{one:legacyReview}})]]));
  p.change('queue','all');p.click('choice-news');p.click('save');p.click('undo');
  assert.deepEqual(p.state().reviews.one,legacyReview);
  assert.equal(p.state().drafts.one.category,'news');
  assert.equal(p.state().history.length,2);
});

test('shortcuts choose, confirm and undo; repeated keys cannot confirm more videos',()=>{
  const p=page();p.change('reviewer','Human reviewer');p.key('4');
  assert.equal(p.$('category').value,'news');
  p.key('Enter',{metaKey:true});assert.equal(Object.keys(p.state().reviews).length,1);
  const repeated=p.key('Enter',{metaKey:true,repeat:true});
  assert.equal(repeated.prevented,true);assert.equal(Object.keys(p.state().reviews).length,1);
  p.key('u');assert.deepEqual(p.state().reviews,{});
});

test('single-key shortcuts do not alter reviews while typing, composing, using dropdowns, or disabled',()=>{
  const p=page();p.change('reviewer','Human reviewer');
  for(const tagName of ['INPUT','SELECT','TEXTAREA']){p.key('4',{target:{tagName}});p.key('s',{target:{tagName}})}
  p.key('4',{isComposing:true});
  assert.equal(p.$('category').value,'conference_session');assert.deepEqual(p.state().reviews,{});
  p.$('shortcuts').checked=false;p.$('shortcuts').onchange();p.key('s');p.key('4');
  assert.deepEqual(p.state().deferred,{});assert.equal(p.$('category').value,'conference_session');
  assert.equal(page(p.storage).$('shortcuts').checked,false);
});

test('explicit confirm shortcut also works after selecting the evidence dropdown',()=>{
  const p=page();p.change('reviewer','Human reviewer');p.change('evidence','transcript_reviewed');
  p.key('Enter',{ctrlKey:true,target:{tagName:'SELECT'}});
  assert.equal(p.state().reviews.one.annotation.evidence,'transcript_reviewed');
  assert.equal(p.$('case-meta').textContent,'two · development');
});

test('a fast double click does not confirm the next video',()=>{
  const p=page();p.change('reviewer','Human reviewer');p.click('save');p.click('save',10);
  assert.equal(Object.keys(p.state().reviews).length,1);assert.equal(p.$('case-meta').textContent,'two · development');
});

test('completion shows remaining deferred videos instead of looping over confirmed reviews',()=>{
  const p=page();p.change('reviewer','Human reviewer');p.click('skip');p.click('save');p.click('save');p.click('save');
  assert.equal(p.$('empty').hidden,false);assert.equal(p.$('save').disabled,true);
  assert.match(p.$('empty-description').textContent,/1 video is waiting/);
  p.click('show-later');assert.equal(p.$('case-meta').textContent,'one · development');
});

test('technical topic and work fit are independent, persisted and exported',()=>{
  let p=page();p.change('reviewer','Human reviewer');p.click('choice-technical_talk');p.change('topic-fit','outside');
  assert.equal(p.$('decision').textContent,'Block this video');
  p=page(p.storage);assert.equal(p.$('topic-fit').value,'outside');p.click('save');p.click('export');
  const annotation=JSON.parse(p.$('export-content').value).reviews[0].annotation;
  assert.equal(annotation.category,'technical_talk');assert.equal(annotation.action,'block');
  assert.equal(annotation.source_type,'technical');assert.equal(annotation.topic_fit,'outside');
  p.click('undo');assert.equal(p.$('topic-fit').value,'outside');assert.deepEqual(p.state().reviews,{});
});

test('launch shortcut qualifies and curiosity shortcut blocks without changing the source',()=>{
  const p=page();p.key('9');assert.equal(p.$('category').value,'launch_announcement');
  assert.equal(p.$('decision').textContent,'Allow this video');
  p.key('0');assert.equal(p.$('category').value,'technical_interest');
  assert.equal(p.$('decision').textContent,'Block this video');assert.equal(p.$('source-type').value,'technical');
  assert.deepEqual(p.state().reviews,{});
});

test('an uncertain source cannot allow an otherwise relevant session',()=>{
  const p=page();p.change('source-type','uncertain');assert.equal(p.$('decision').textContent,'Needs a closer look');
  p.change('source-type','technical');p.change('topic-fit','uncertain');assert.equal(p.$('decision').textContent,'Needs a closer look');
  p.click('choice-news');assert.equal(p.$('decision').textContent,'Block this video');
});

test('updated suggestions are drafts and never rewrite older human decisions',()=>{
  const original=JSON.stringify({version:4,reviewer:'Human reviewer',reviews:{one:legacyReview},exposures:{two:{source:'local-review-rules-v1',category:'news',action:'block'}}});
  const p=page(new Map([[key,original]]));
  assert.equal(p.storage.get(key+':before-focus-v2'),original);
  assert.equal(p.state().exposures.two.previous_suggestions[0].source,'local-review-rules-v1');
  p.change('queue','all');assert.match(p.$('recommendation-label').textContent,/earlier policy/);
  p.click('use-suggestion');assert.deepEqual(p.state().reviews.one,legacyReview);
  assert.equal(p.$('source-type').value,'technical');assert.equal(p.$('topic-fit').value,'in_field');
  p.click('save');assert.equal(p.state().reviews.one.annotation.policy_version,'youtube-focus-v3');
  p.click('undo');assert.deepEqual(p.state().reviews.one,legacyReview);
});

test('inline preview loads only the selected video without autoplay or evidence changes',()=>{
  const p=page(),frame=p.$('video-frame').children[0],url=new URL(frame.src);
  assert.equal(frame.tagName,'IFRAME');
  assert.equal(url.origin,'https://www.youtube-nocookie.com');
  assert.equal(url.pathname,'/embed/aaaaaaaaaaa');assert.equal(url.searchParams.get('autoplay'),'0');
  assert.equal(url.searchParams.get('playsinline'),'1');assert.equal(url.searchParams.has('list'),false);
  assert.equal(frame.referrerPolicy,'strict-origin-when-cross-origin');
  assert.equal(p.$('evidence').value,'metadata_only');assert.deepEqual(p.state().reviews,{});
  p.click('choice-news');assert.equal(p.$('video-frame').children[0],frame);
});

test('moving on or leaving the page removes the old player; returning restores the current video',()=>{
  const p=page(),first=p.$('video-frame').children[0];p.click('next');
  assert.notEqual(p.$('video-frame').children[0],first);
  assert.match(p.$('video-frame').children[0].src,/embed\/bbbbbbbbbbb/);
  p.hide();assert.equal(p.$('video-frame').children.length,0);
  p.show();assert.match(p.$('video-frame').children[0].src,/embed\/bbbbbbbbbbb/);
  p.change('queue','reviewed');assert.equal(p.$('video-frame').children.length,0);
});

test('hide-video preference persists and a watched-evidence click remains an unconfirmed draft',()=>{
  let p=page();p.click('toggle-preview');
  assert.equal(p.$('video-frame').children.length,0);assert.equal(p.$('video-evidence').disabled,true);
  p=page(p.storage);assert.equal(p.$('video-frame').children.length,0);
  p.click('toggle-preview');p.click('video-evidence');
  assert.equal(p.$('evidence').value,'video_viewed');assert.deepEqual(p.state().reviews,{});
  p.click('next');assert.equal(p.$('evidence').value,'metadata_only');
});

test('Short preview stays a single embedded video with a strict block label',()=>{
  const p=page();p.click('next');p.click('next');
  assert.equal(p.$('video-frame').dataset.format,'short');
  assert.match(p.$('video-frame').children[0].src,/embed\/ccccccccccc\?/);
  assert.equal(p.$('category').value,'shorts');assert.equal(p.$('category').disabled,true);
  assert.equal(p.$('decision').textContent,'Block this video');
});

test('malformed video IDs cannot load a frame or widen the allowed embed host',()=>{
  const original=cases[0].video_id;
  try{cases[0].video_id='aaaaaaaaaaa?redirect=https://example.com';const p=page();
    assert.equal(p.$('video-frame').children.length,0);assert.match(p.$('preview-note').textContent,/unavailable/);
  }finally{cases[0].video_id=original}
  assert.match(template,/frame-src https:\/\/www\.youtube-nocookie\.com\/embed\/;/);
  assert.match(template,/script-src 'unsafe-inline';/);
});

test('under one minute warns without relabeling or confirming; a format check clears the guard',()=>{
  try{
    cases[0].metadata.duration_seconds=59;
    let p=page();
    assert.equal(p.$('category').value,'conference_session');
    assert.equal(p.$('format').value,'unknown');assert.equal(p.$('evidence').value,'metadata_only');
    assert.equal(p.$('decision').textContent,'Needs a closer look');
    assert.match(p.$('format-note').textContent,/likely a Short/);assert.deepEqual(p.state().reviews,{});
    p.change('reviewer','Human reviewer');p.click('save');
    assert.equal(p.state().reviews.one.annotation.action,'review');
    p.click('undo');p.change('format','standard');
    assert.equal(p.$('decision').textContent,'Allow this video');
    assert.equal(p.$('format-note').textContent,'Regular video verified');
    assert.match(p.$('reason').textContent,/Regular video format is verified/);
    p=page(p.storage);p.click('save');
    assert.equal(p.state().reviews.one.annotation.action,'allow');
    assert.equal(p.state().reviews.one.format_evidence,'human_verified_source_format');
    assert.equal(p.state().reviews.one.annotation.evidence,'metadata_only');
  }finally{delete cases[0].metadata.duration_seconds}
});

test('duration hint uses less than sixty seconds, cannot unblock news and preserves saved reviews',()=>{
  try{
    for(const seconds of [60,180,0,-1,'45',true]){
      cases[0].metadata.duration_seconds=seconds;
      assert.equal(page().$('decision').textContent,'Allow this video');
    }
    cases[0].metadata.duration_seconds=45;
    let p=page();p.click('choice-news');assert.equal(p.$('decision').textContent,'Block this video');
    p=page(new Map([[key,JSON.stringify({reviewer:'Human reviewer',reviews:{one:legacyReview}})]]));
    p.change('queue','all');assert.deepEqual(p.state().reviews.one,legacyReview);
    assert.equal(p.$('decision').textContent,'Allow this video');
  }finally{delete cases[0].metadata.duration_seconds}
});

test('podcast category blocks technical content, exports and supports undo',()=>{
  let p=page();p.change('reviewer','Human reviewer');p.key('p');
  assert.equal(p.$('category').value,'podcast');
  assert.equal(p.$('choice-podcast').attributes['aria-pressed'],'true');
  assert.equal(p.$('source-type').value,'technical');assert.equal(p.$('topic-fit').value,'in_field');
  assert.equal(p.$('decision').textContent,'Block this video');assert.deepEqual(p.state().reviews,{});
  p=page(p.storage);p.click('save');p.click('export');
  const review=JSON.parse(p.$('export-content').value).reviews[0];
  assert.equal(review.annotation.category,'podcast');assert.equal(review.annotation.action,'block');
  assert.equal(review.annotation.policy_version,'youtube-focus-v3');
  p.click('undo');assert.deepEqual(p.state().reviews,{});assert.equal(p.$('category').value,'podcast');
});

test('podcast shortcut does not change fields while typing or override a known Short',()=>{
  const p=page();p.key('p',{target:{tagName:'INPUT'}});assert.equal(p.$('category').value,'conference_session');
  p.click('next');p.click('next');p.key('p');assert.equal(p.$('category').value,'shorts');
  assert.equal(p.$('decision').textContent,'Block this video');
});

test('new podcast policy preserves an existing work-fit review and its original policy version',()=>{
  const old={...legacyReview,annotation:{...legacyReview.annotation,category:'technical_interest',action:'block',source_type:'uncertain',topic_fit:'uncertain',policy_version:'youtube-focus-v2'}};
  const p=page(new Map([[key,JSON.stringify({reviewer:'Human reviewer',reviews:{one:old}})]]));
  p.change('queue','all');assert.deepEqual(p.state().reviews.one,old);
  assert.equal(p.$('category').value,'technical_interest');
  assert.equal(p.$('decision').textContent,'Block this video');
  assert.match(p.$('recommendation-label').textContent,/earlier policy/);
});
