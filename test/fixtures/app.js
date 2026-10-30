// Synthetic host adapter. It is intentionally not the real DSH Chat/composer.
const record=window.fixtureEvidence={expectedBootStops:0,errors:[],networkAttempts:[],violations:[],copyEvents:[],insertions:[],emits:[],sent:[],native:{registered:0,opened:0,dismissed:0},disposed:false};
window.fetch=(...a)=>{record.networkAttempts.push('fetch:'+a[0]);return Promise.reject(new Error('Fixture denies fetch'));};
window.XMLHttpRequest=class{constructor(){record.networkAttempts.push('XHR');throw new Error('Fixture denies XHR');}};
window.WebSocket=class{constructor(u){record.networkAttempts.push('WebSocket:'+u);throw new Error('Fixture denies WebSocket');}};
window.EventSource=class{constructor(u){record.networkAttempts.push('EventSource:'+u);throw new Error('Fixture denies EventSource');}};
window.addEventListener('error',e=>record.errors.push(String(e.message)));
window.addEventListener('unhandledrejection',e=>record.errors.push(String(e.reason)));
document.addEventListener('securitypolicyviolation',e=>record.violations.push({uri:e.blockedURI,directive:e.effectiveDirective}));
// Observe trusted native copy before plugin's stopImmediatePropagation; never fake a copy event.
document.addEventListener('contextmenu',event=>{record.contextTargets??=[];record.contextTargets.push({className:event.target.className,tag:event.target.tagName,annotation:event.target.closest('[data-dsh-anno-tag]')?.getAttribute('data-dsh-anno-tag')});},true);
document.addEventListener('copy',event=>{const selected=window.getSelection()?.toString();setTimeout(()=>record.copyEvents.push({trusted:event.isTrusted,selected,prevented:event.defaultPrevented,text:event.clipboardData?.getData('text/plain')}),0);},true);
window.__ModuleLoader__={create(o){window.fixtureModules=o.staticModules;record.expectedBootStops++;throw new Error('FixtureStop: module capture only; DSH boot denied');},load(entry){window.fixturePlugin=entry.factory(id=>{if(!window.fixtureModules[id])throw new Error('Unmapped require:'+id);return window.fixtureModules[id];});}};
try{
 await import('/official/assets/index--TtJvO-i.js');
 const modules=window.fixtureModules, React=modules.react, h=React.createElement, {createRoot}=modules['react-dom/client'];
 const text='Alpha beta prose target.\n\n文前 $x^2+y^2=z^2$ 文后。\n\n$$\n\\int_0^1 x^2\\,dx=\\frac13\n$$\n\n```javascript\nfunction square(x) {\n  const b = 2;\n  return x * x + b;\n}\n```\n\nAfter code final paragraph.';
 const labels={code:{copyLabel:'复制代码',copiedLabel:'已复制'},footnotes:'脚注'};
 const sourceRoot=createRoot(document.getElementById('source-1'));let sourceRevision=0;
 function renderSource(){sourceRoot.render(h(modules['@deepseek-ai/dsh-client-ui-primitives'].MarkdownText,{key:sourceRevision,text,streaming:false,labels}));}
 renderSource();
 const remount=document.createElement('button');remount.id='remount-source';remount.textContent='重挂合成正文';remount.onclick=()=>{sourceRevision++;renderSource();};document.querySelector('header').append(remount);
 const nodes=new Map([['source-1',{kind:'assistant-step',data:{status:'settled',turn:1,blocks:[{kind:'reasoning',text:'REASONING_MUST_NOT_APPEAR'},{kind:'text',text}]}}]]);
 const snapshot={nodes,order:['source-1'],locations:{getTurn(turn){return turn===1?['source-1']:snapshot.order.filter(k=>nodes.get(k)?.location?.turn===turn);}}};
 const effects=[], slots=new Map();let source,interaction,sidebarRoot,nativeRoot;
 const draft=document.getElementById('draft');
 let draftRev=0,occurrences=[];
 function setDraft(value){draft.value=value;draftRev++;occurrences=[];renderChips();}
 function validateSpan(span){const size=draft.value.length-occurrences.reduce((n,o)=>n+o.length-1,0);if(!span||!Number.isInteger(span.start)||!Number.isInteger(span.end)||!Number.isInteger(span.draftRev)||span.draftRev!==draftRev||span.start<0||span.start>span.end||span.end>size){record.contractRejected??=[];record.contractRejected.push({span,size,draftRev});return false;}return true;}
 function renderChips(){const chips=document.getElementById('chips');chips.replaceChildren();for(const o of occurrences){const chip=document.createElement('button');chip.className='fixture-chip';chip.dataset.composerChip='annotate';chip.dataset.dshAnnoTag=o.ref;chip.textContent=o.ref;chips.append(chip);}}
 draft.addEventListener('input',()=>{draftRev++;occurrences=occurrences.filter(o=>draft.value.slice(o.offset,o.offset+o.length)==='!'+o.ref+'!');renderChips();});
 function projectedToSource(index){let delta=0;for(const o of occurrences.slice().sort((a,b)=>a.offset-b.offset)){if(index>o.offset-delta)delta+=o.length-1;}return index+delta;}
 function replaceSpan(span,text,reference){if(!validateSpan(span))return false;const a=projectedToSource(span.start),b=projectedToSource(span.end);const shift=text.length-(b-a);occurrences=occurrences.filter(o=>o.offset+o.length<=a||o.offset>=b).map(o=>({...o,offset:o.offset>=b?o.offset+shift:o.offset}));draft.value=draft.value.slice(0,a)+text+draft.value.slice(b);draftRev++;if(reference)occurrences.push({source:reference.source,ref:reference.ref,offset:a,length:text.length,clipboardText:text,occurrenceId:record.insertions.length+1});renderChips();return true;}
 const scope={key:'synthetic-app',emit(name,payload){record.emits.push({name,payload});if(name!=='slash/input-insert-text')throw new Error('Unexpected emit');if(!payload.span)throw new Error('Official InsertTextRequest.span is required');return replaceSpan(payload.span,payload.text)?true:undefined;},bail(name,payload){record.bails??=[];record.bails.push({name,payload});return this.emit(name,payload);}};
 const shell={state:{getSnapshot(){return {draft:draft.value,draftRev,occurrences:occurrences.map(o=>({...o}))};}},setDraft,focus(){record.focuses=(record.focuses||0)+1;draft.focus();},insertReference(ref,span){if(!validateSpan(span))return false;if(typeof ref.source!=='string'||typeof ref.ref!=='string'||typeof ref.clipboardText!=='string')return false;const applied=replaceSpan(span,ref.clipboardText,ref);record.insertions.push({ref,span,applied});return applied;}};
 record.guardSelfCheck = !validateSpan(undefined) && !validateSpan({start:0,end:1,draftRev:-1});
 const nativeMode=new URL(location.href).searchParams.get('native')==='1';
 const ctx={effect(fn){const disposer=fn();if(typeof disposer==='function')effects.push(disposer);},sessions:{scope(id){if(id!=='synthetic-app')throw new Error('Unexpected session');return scope;},list:{getSnapshot(){return {byId:{}};}}},conversation:{input:{for(){return shell;}}},inputTriggers:{registerSource(value){source=value;return()=>{source=null;};}},slots:{inject(name,fn){return fn();},register(spec,component){slots.set(spec.name+'|'+spec.key,component);return()=>slots.delete(spec.name+'|'+spec.key);}},sidebarRightTabs:{register(){return()=>{};}},sidebarRight:{openTab(){openSidebar();}},uiConversation:{binding(id){if(id!=='synthetic-app')throw new Error('Unexpected snapshot session');return{target(){return{getSnapshot(){return snapshot;}};}};}}};
 if(nativeMode){ctx.uiConversation.interactions={register(value){interaction=value;record.native.registered++;return()=>{interaction=null;};}};
  // This is a fake public interaction host, not the official Chat host. Real user selection triggers the registered handler.
  document.addEventListener('pointerup',event=>{if(!event.target.closest('#transcript')||!interaction||window.getSelection()?.isCollapsed)return;interaction.onInteraction({sessionId:'synthetic-app',trigger:'selection',open(){record.native.opened++;const Toolbar=slots.get('conversation.chat.text-interaction|'+interaction.id);nativeRoot??=createRoot(document.getElementById('native-surface'));nativeRoot.render(h(Toolbar,{dismiss(){record.native.dismissed++;nativeRoot.render(null);}}));}});});}
 function openSidebar(){const Component=slots.get('sidebar.right.pane.tab|dsh-annotate/history');if(!Component)throw new Error('Sidebar slot missing');sidebarRoot??=createRoot(document.getElementById('sidebar'));sidebarRoot.render(h(Component));}
 document.getElementById('open-sidebar').onclick=openSidebar;
 const replyButton=document.createElement('button');replyButton.id='synthetic-reply';replyButton.textContent='添加合成回复引用';replyButton.onclick=()=>{const key='reply-2',reply='SYNTHETIC_REPLY !2-1!';nodes.set(key,{kind:'assistant-step',location:{turn:2},data:{status:'settled',turn:2,blocks:[{kind:'text',text:reply}]}});snapshot.order.push(key);const row=document.createElement('div');row.id=key;row.dataset.chatFlowKind='assistant-step';row.dataset.chatNodeKey=key;row.dataset.chatTurn='2';row.textContent=reply;document.getElementById('transcript').append(row);};document.querySelector('header').append(replyButton);
 document.getElementById('send').onclick=async()=>{let value=draft.value;for(const o of occurrences)value=value.replace('!'+o.ref+'!',(await source.codec.serialize(o.ref)).trim());record.sent.push(value);const turn=record.sent.length+1,key='user-'+turn;nodes.set(key,{kind:'user',location:{turn},data:{content:[{type:'text',text:value}]}});snapshot.order.push(key);const row=document.createElement('div');row.dataset.chatFlowKind='user';row.dataset.chatNodeKey=key;row.dataset.chatTurn=String(turn);const p=document.createElement('p');p.textContent=value;row.append(p);document.getElementById('transcript').append(row);occurrences=[];setDraft('');};
 document.getElementById('dispose').onclick=()=>{for(const fn of effects.reverse())fn();sidebarRoot?.unmount();nativeRoot?.unmount();record.disposed=true;document.getElementById('status').textContent='DISPOSED';};
 // Expose read-only measurements / deliberate codec probes, never a production context.
 window.fixtureState=()=>({store:JSON.parse(localStorage.getItem('dsh-annotate/v1/synthetic-app')||'{"items":[]}'),draft:draft.value,occurrences,record});
 const probes=document.createElement('button');probes.id='probe-note-codec';probes.textContent='检查私有笔记 codec';probes.onclick=async()=>{record.noteCodec=await source.codec.serialize('N1-1');record.noteClipboard=source.codec.clipboardText('N1-1');document.getElementById('evidence').textContent=JSON.stringify({noteCodec:record.noteCodec,noteClipboard:record.noteClipboard});};document.querySelector('header').append(probes);
 await import('/plugin.js');
 window.fixturePlugin.apply(ctx);
 document.getElementById('status').textContent='READY v'+document.documentElement.dataset.dshAnnotateVersion+' / '+(nativeMode?'public registry + fake host':'fallback mouseup')+' / synthetic only';
}catch(e){record.errors.push(String(e));document.getElementById('status').textContent='FAILED: '+e;}
