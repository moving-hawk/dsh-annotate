// Synthetic host adapter. It is intentionally not the real DSH Chat/composer.
const record=window.fixtureEvidence={expectedBootStops:0,errors:[],networkAttempts:[],violations:[],copyEvents:[],insertions:[],emits:[],sent:[],native:{registered:0,opened:0,dismissed:0},shortcut:{injected:0,deps:[],registered:0,opens:0,kind:null,target:false},disposed:false};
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
// /fixture/modules.js already registered the React and primitives bundles and
// owns __ModuleLoader__.create(); only the plugin bundle needs a factory adapter.
window.__ModuleLoader__.load=entry=>{window.fixturePlugin=entry.factory(id=>{if(!window.fixtureModules[id])throw new Error('Unmapped require:'+id);return window.fixtureModules[id];});};
try{
 const modules=window.__materializeFixtureModules(), primitives=modules['@deepseek-ai/dsh-client-ui-primitives'], React=modules.react, h=React.createElement, {createRoot}=modules['react-dom/client'];
 const copyCases=new URL(location.href).searchParams.get('copycases')==='1';
 const displayCases=copyCases?'$$\na^2+b^2=c^2\n$$\n\n$$\n\\int_0^1 x^2\\,dx=\\frac{a+b}{c+d}\n$$\n\n$$\n\\begin{aligned} a^2+b^2&=c^2 \\\\ x+y&=z \\end{aligned}\n$$\n\n$$\n\\mathbb{R}+x^2=y^2\\tag{1}\n$$\n\n$$\n\\begin{cases} x^2 & x>0 \\\\ -x & x\\le 0 \\end{cases}\n$$':'$$\n\\int_0^1 x^2\\,dx=\\frac13\n$$';
 const text='Alpha beta prose target.\n\n文前 $x^2+y^2=z^2$ 文后。\n\n'+displayCases+'\n\n```javascript\nfunction square(x) {\n  const b = 2;\n  return x * x + b;\n}\n```\n\nAfter code final paragraph.\n\n## Markdown 标记段\n\n**粗体** 与 *斜体* 与 ~~删除~~ 与 `行内代码` 与 [链接](https://example.com/docs)。\n\n- 列表一\n- 列表二\n\n> 引用行 **粗体引用**';
 const labels={code:{copyLabel:'复制代码',copiedLabel:'已复制'},footnotes:'脚注'};
 const sourceRoot=createRoot(document.getElementById('source-1'));let sourceRevision=0;
 function renderSource(){sourceRoot.render(h(primitives.MarkdownText,{key:sourceRevision,text,streaming:false,labels}));}
 renderSource();
 const remount=document.createElement('button');remount.id='remount-source';remount.textContent='重挂合成正文';remount.onclick=()=>{sourceRevision++;renderSource();};document.querySelector('header').append(remount);
 const nodes=new Map([['source-1',{kind:'assistant-step',data:{status:'settled',turn:1,blocks:[{kind:'reasoning',text:'REASONING_MUST_NOT_APPEAR'},{kind:'text',text}]}}]]);
 const snapshot={nodes,order:['source-1'],locations:{getTurn(turn){return turn===1?['source-1']:snapshot.order.filter(k=>nodes.get(k)?.location?.turn===turn);}}};
 const effects=[], slots=new Map();let source,interaction,sidebarRoot,nativeRoot,shortcutCommand=null;
 // Fake SidebarRightController: the real host resolves commandTarget(root) only
 // while the annotation page is actually on screen (dock column expanded and the
 // annotation page current), and hide(tabId) is the same-key "close" path. This
 // stub mirrors open/collapsed/page/float state plus the Element visibility
 // semantics, so both toggle branches are reachable in the synthetic host.
 const sidebarState={open:false,collapsed:false,page:'annotate',float:false};
 record.sidebar={hides:[],toggles:0,closes:[]};
 function sidebarVisible(){return sidebarState.open&&!sidebarState.collapsed&&sidebarState.page==='annotate';}
 function sidebarElement(){return document.getElementById('sidebar');}
 function sidebarMount(){const Component=slots.get('sidebar.right.pane.tab|dsh-annotate/history');if(!Component)throw new Error('Sidebar slot missing');sidebarRoot??=createRoot(sidebarElement());sidebarRoot.render(h(Component));sidebarElement().removeAttribute('hidden');}
 function sidebarUnmount(){if(sidebarRoot)sidebarRoot.render(null);}
 function sidebarHide(){sidebarElement().setAttribute('hidden','');}
 function sidebarCommandTarget(el){const visible=sidebarVisible();record.shortcut.target=!!el;if(window.__fixtureNoSessionSidebar)return undefined;if(el&&el.nodeType===1){if(!visible||!el.closest('#sidebar'))return undefined;return {sessionId:'synthetic-app',paneId:'pane-1',host:sidebarState.float?'float':'dock',tabId:'tab-annotate',occurrence:null,navigationRevision:1};}return {sessionId:'synthetic-app',paneId:'pane-1',host:'dock',tabId:(sidebarState.open&&sidebarState.page==='annotate')?'tab-annotate':undefined,occurrence:null,navigationRevision:1};}
 function sidebarHideTab(tabId){record.sidebar.hides.push(tabId==null?null:String(tabId));if(tabId!=='tab-annotate')return true;if(sidebarState.float){sidebarState.float=false;return true;}if(sidebarState.open&&!sidebarState.collapsed){sidebarState.collapsed=true;sidebarHide();}return true;}
 function sidebarToggleExpanded(){record.sidebar.toggles+=1;sidebarState.collapsed=!sidebarState.collapsed;if(sidebarState.collapsed)sidebarHide();else if(sidebarState.open&&sidebarState.page==='annotate')sidebarMount();return sidebarState.collapsed;}
 function sidebarCloseTarget(target){record.sidebar.closes.push(target&&target.tabId!=null?String(target.tabId):null);sidebarHideTab(target&&target.tabId!=null?target.tabId:'tab-annotate');return 'closed';}
 const draft=document.getElementById('draft');
 let draftRev=0,occurrences=[];
 function setDraft(value){draft.value=value;draftRev++;occurrences=[];renderChips();}
 function validateSpan(span){const size=draft.value.length-occurrences.reduce((n,o)=>n+o.length-1,0);if(!span||!Number.isInteger(span.start)||!Number.isInteger(span.end)||!Number.isInteger(span.draftRev)||span.draftRev!==draftRev||span.start<0||span.start>span.end||span.end>size){record.contractRejected??=[];record.contractRejected.push({span,size,draftRev});return false;}return true;}
 function renderChips(){const chips=document.getElementById('chips');chips.replaceChildren();for(const o of occurrences){const chip=document.createElement('button');chip.className='fixture-chip';chip.dataset.composerChip='annotate';chip.dataset.dshAnnoTag=o.ref;chip.textContent=o.ref;chips.append(chip);}}
 draft.addEventListener('input',()=>{draftRev++;occurrences=occurrences.filter(o=>draft.value.slice(o.offset,o.offset+o.length)==='!'+o.ref+'!');renderChips();});
 function projectedToSource(index){let delta=0;for(const o of occurrences.slice().sort((a,b)=>a.offset-b.offset)){if(index>o.offset-delta)delta+=o.length-1;}return index+delta;}
 function replaceSpan(span,text,reference){if(!validateSpan(span))return false;const a=projectedToSource(span.start),b=projectedToSource(span.end);const shift=text.length-(b-a);occurrences=occurrences.filter(o=>o.offset+o.length<=a||o.offset>=b).map(o=>({...o,offset:o.offset>=b?o.offset+shift:o.offset}));draft.value=draft.value.slice(0,a)+text+draft.value.slice(b);draftRev++;if(reference)occurrences.push({source:reference.source,ref:reference.ref,offset:a,length:text.length,clipboardText:text,occurrenceId:record.insertions.length+1});renderChips();return true;}
 const scope={key:'synthetic-app',emit(name,payload){record.emits.push({name,payload});if(name!=='slash/input-insert-text')throw new Error('Unexpected emit');if(!payload.span)throw new Error('Official InsertTextRequest.span is required');return replaceSpan(payload.span,payload.text)?true:undefined;},bail(name,payload){record.bails??=[];record.bails.push({name,payload});return this.emit(name,payload);}};
 const shell={state:{getSnapshot(){return {draft:draft.value,draftRev,occurrences:occurrences.map(o=>({...o}))};}},setDraft,focus(){record.focuses=(record.focuses||0)+1;draft.focus();},insertText(text,span){return replaceSpan(span,text);},insertReference(ref,span){if(!validateSpan(span))return false;if(typeof ref.source!=='string'||typeof ref.ref!=='string'||typeof ref.clipboardText!=='string')return false;const applied=replaceSpan(span,ref.clipboardText,ref);record.insertions.push({ref,span,applied});return applied;}};
 record.guardSelfCheck = !validateSpan(undefined) && !validateSpan({start:0,end:1,draftRev:-1});
 const nativeMode=new URL(location.href).searchParams.get('native')==='1';
 const ctx={effect(fn){const disposer=fn();if(typeof disposer==='function')effects.push(disposer);},inject(deps,callback){record.shortcut.injected+=1;record.shortcut.deps.push([...deps]);if(deps.includes('shortcuts')){const scoped={shortcuts:{register(def){shortcutCommand=def;record.shortcut.registered+=1;record.shortcut.id=def.id;record.shortcut.defaults=JSON.parse(JSON.stringify(def.defaults));record.shortcut.label=typeof def.label==='function'?def.label():def.label;record.shortcut.regions=Array.isArray(def.regions)?def.regions.slice():[];record.shortcut.modals=Array.isArray(def.modals)?def.modals.slice():[];record.shortcut.hasResolve=typeof def.resolve==='function';record.shortcut.aliases=Array.isArray(def.aliases)?def.aliases.slice():[];record.shortcut.labelSource=typeof def.label==='function'?'function':'value';return function(){record.shortcut.unregistered=(record.shortcut.unregistered||0)+1;};}}};return callback(scoped);}return callback({});},sessions:{scope(id){if(id!=='synthetic-app')throw new Error('Unexpected session');return scope;},list:{getSnapshot(){return {byId:{}};}}},conversation:{input:{for(){return shell;}}},inputTriggers:{registerSource(value){source=value;return()=>{source=null;};}},slots:{inject(name,fn){return fn();},register(spec,component){slots.set(spec.name+'|'+spec.key,component);return()=>slots.delete(spec.name+'|'+spec.key);}},sidebarRightTabs:{register(spec){record.sidebarTypes??=[];record.sidebarTypes.push({id:spec.id,kind:spec.kind});return()=>{};}},sidebarRight:{commandTarget(el){return sidebarCommandTarget(el);},openTabFromTarget(kind,target){record.shortcut.opens+=1;record.shortcut.kind=kind;record.shortcut.target=!!target;openSidebar();return true;},openTab(){openSidebar();},hide(tabId){return sidebarHideTab(tabId);},toggleExpanded(){return sidebarToggleExpanded();},isExpanded(){return sidebarState.open&&!sidebarState.collapsed;},isTargetCurrent(target){return !!target&&target.sessionId==='synthetic-app';},closeTarget(target){return sidebarCloseTarget(target);},active(){return sidebarVisible()?{sessionId:'synthetic-app',paneId:'pane-1',host:sidebarState.float?'float':'dock',tabId:'tab-annotate'}:undefined;}},uiConversation:{binding(id){if(id!=='synthetic-app')throw new Error('Unexpected snapshot session');return{target(){return{getSnapshot(){return snapshot;}};}};}}};
 if(nativeMode){ctx.uiConversation.interactions={register(value){interaction=value;record.native.registered++;return()=>{interaction=null;};}};
  // This is a fake public interaction host, not the official Chat host. Real user selection triggers the registered handler.
  document.addEventListener('pointerup',event=>{if(!event.target.closest('#transcript')||!interaction||window.getSelection()?.isCollapsed)return;interaction.onInteraction({sessionId:'synthetic-app',trigger:'selection',open(){record.native.opened++;const Toolbar=slots.get('conversation.chat.text-interaction|'+interaction.id);nativeRoot??=createRoot(document.getElementById('native-surface'));nativeRoot.render(h(Toolbar,{dismiss(){record.native.dismissed++;nativeRoot.render(null);}}));}});});}
 function openSidebar(){sidebarState.open=true;sidebarState.collapsed=false;sidebarState.page='annotate';sidebarMount();}
 document.getElementById('open-sidebar').onclick=openSidebar;
 // Test controls for the synthetic sidebar host (task-7): page switches,
 // expand/collapse, float state and a no-session mode for resolve() probes.
 window.fixtureSidebar={state:()=>({...sidebarState,visible:sidebarVisible(),sidebarHidden:sidebarElement().hasAttribute('hidden'),visibleTabs:[...document.querySelectorAll('[data-dsh-anno-tab]')].filter(t=>t.getClientRects().length>0).map(t=>t.getAttribute('data-dsh-anno-tab')),hides:record.sidebar.hides.slice(),toggles:record.sidebar.toggles}),showPage(name){const page=String(name);sidebarState.page=page;if(page==='annotate'){sidebarState.open=true;sidebarState.collapsed=false;sidebarMount();}else{sidebarUnmount();sidebarHide();}},expand(){sidebarState.open=true;sidebarState.collapsed=false;if(sidebarState.page==='annotate')sidebarMount();},collapse(){sidebarState.collapsed=true;sidebarHide();},float(){sidebarState.float=true;},dropFloat(){sidebarState.float=false;},simulateNoSession(flag){window.__fixtureNoSessionSidebar=!!flag;}};
 const replyButton=document.createElement('button');replyButton.id='synthetic-reply';replyButton.textContent='添加合成回复引用';replyButton.onclick=()=>{const key='reply-2',reply='SYNTHETIC_REPLY !2-1!';nodes.set(key,{kind:'assistant-step',location:{turn:2},data:{status:'settled',turn:2,blocks:[{kind:'text',text:reply}]}});snapshot.order.push(key);const row=document.createElement('div');row.id=key;row.dataset.chatFlowKind='assistant-step';row.dataset.chatNodeKey=key;row.dataset.chatTurn='2';row.textContent=reply;document.getElementById('transcript').append(row);};document.querySelector('header').append(replyButton);
 // Real host DOM for one sent user message (dsh-client-ui-chat UserText):
 // [data-chat-flow-kind="user"][data-chat-node-key] > div (userStack) >
 // div[data-message-bubble][data-text-interaction-source] > inline text node.
 // UserText renders a bare text node, never a <p> wrapper.
 function createUserStack(raw){const stack=document.createElement('div');stack.className='fixture-user-stack';const bubble=document.createElement('div');bubble.className='fixture-bubble';bubble.setAttribute('data-message-bubble','');bubble.setAttribute('data-text-interaction-source','');bubble.append(document.createTextNode(raw));stack.append(bubble);return stack;}
 function createUserRow(key,raw,turn){const row=document.createElement('div');row.dataset.chatFlowKind='user';row.dataset.chatNodeKey=key;row.dataset.chatTurn=String(turn);row.append(createUserStack(raw));return row;}
 function fixtureUserRows(){return [...document.querySelectorAll('#transcript [data-chat-flow-kind="user"][data-chat-node-key]')];}
 function fixtureUserRow(key){return fixtureUserRows().find(r=>r.dataset.chatNodeKey===key)??null;}
 // Raw text always comes from the chat snapshot: decoration is irreversible in DOM.
 function fixtureUserSnapshotText(key){const node=nodes.get(key);if(!node||node.kind!=='user')return null;const parts=(node.data&&(node.data.content||node.data.blocks))||[];return parts.filter(p=>p&&(p.type==='text'||p.kind==='text')).map(p=>p.text||'').join('\n');}
 // Simulate the host React re-committing this row's bubble content: a fresh
 // userStack/bubble + inline text node. Row attributes and the snapshot stay.
 function remountUserBubble(key){const targets=key?[fixtureUserRow(key)]:fixtureUserRows(),rows=[];for(const row of targets){if(!row){rows.push({key,ok:false,reason:'no user row'});continue;}const k=row.dataset.chatNodeKey,raw=fixtureUserSnapshotText(k);if(raw===null){rows.push({key:k,ok:false,reason:'no snapshot user node'});continue;}row.replaceChildren(createUserStack(raw));rows.push({key:k,ok:true,text:raw});}return {ok:rows.length>0&&rows.every(r=>r.ok),count:rows.length,rows};}
 // Simulate list virtualisation remounting the whole row: new row, same key,
 // same turn, same snapshot node, same position in the transcript.
 function rebuildUserRow(key){const targets=key?[fixtureUserRow(key)]:fixtureUserRows(),rows=[];for(const row of targets){if(!row){rows.push({key,ok:false,reason:'no user row'});continue;}const k=row.dataset.chatNodeKey,raw=fixtureUserSnapshotText(k);if(raw===null){rows.push({key:k,ok:false,reason:'no snapshot user node'});continue;}row.replaceWith(createUserRow(k,raw,row.dataset.chatTurn||'1'));rows.push({key:k,ok:true,text:raw});}return {ok:rows.length>0&&rows.every(r=>r.ok),count:rows.length,rows};}
 window.fixtureUserRebuild={remountBubble:remountUserBubble,rebuildRow:rebuildUserRow,keys:()=>fixtureUserRows().map(r=>r.dataset.chatNodeKey),snapshotText:fixtureUserSnapshotText};
 // Test-only injection of an already-sent user message: the chat snapshot node
 // plus the same real row DOM the send path builds, without touching
 // record.sent. Used by the legacy-fence reproduction and after-fix regressions.
 function fixtureInjectUserMessage(key,raw){const k=String(key);if(nodes.has(k))return {key:k,ok:false,reason:'duplicate key'};const turn=snapshot.order.length+1;nodes.set(k,{kind:'user',location:{turn},data:{content:[{type:'text',text:String(raw)}]}});snapshot.order.push(k);document.getElementById('transcript').append(createUserRow(k,String(raw),turn));return {key:k,ok:true,turn};}
 window.fixtureInjectUserMessage=fixtureInjectUserMessage;
 const remountUserButton=document.createElement('button');remountUserButton.id='remount-user-bubble';remountUserButton.textContent='重挂用户气泡';remountUserButton.onclick=()=>{remountUserBubble();};
 const rebuildUserButton=document.createElement('button');rebuildUserButton.id='rebuild-user-row';rebuildUserButton.textContent='重建用户行';rebuildUserButton.onclick=()=>{rebuildUserRow();};
 document.querySelector('header').append(remountUserButton,rebuildUserButton);
 document.getElementById('send').onclick=async()=>{let value=draft.value;for(const o of occurrences.slice().sort((a,b)=>b.offset-a.offset)){const serialized=await source.codec.serialize(o.ref);if(typeof serialized!=='string')throw new Error('codec returned non-string for '+o.ref);record.serialized??=[];record.serialized.push({ref:o.ref,text:serialized});value=value.slice(0,o.offset)+serialized+value.slice(o.offset+o.length);}record.sent.push(value);const turn=record.sent.length+1,key='user-'+turn;nodes.set(key,{kind:'user',location:{turn},data:{content:[{type:'text',text:value}]}});snapshot.order.push(key);document.getElementById('transcript').append(createUserRow(key,value,turn));occurrences=[];setDraft('');};
 // A streaming assistant row built the way the host builds one: a
 // `[data-streaming]` wrapper around the official MarkdownText, inside a
 // `[data-chat-node-key]` row. The plugin decorates this DOM for real, so the
 // chunk sequence below exercises its decoration pass against React's own
 // text/strong nodes (the misaligned-text report).
 const streamRows=new Map();
 window.fixtureStreamRow=(()=>{
  function rowFor(key,turn){const row=document.createElement('div');row.id=key;row.dataset.chatFlowKind='assistant-step';row.dataset.chatNodeKey=key;row.dataset.chatTurn=String(turn);document.getElementById('transcript').append(row);return row;}
  function mount(entry){const root=createRoot(entry.mount);entry.root=root;const LABELS=labels;render(entry,true);}
  let entry=null;
  function render(e,streaming){
   const wrapper=h('div',streaming?{'data-streaming':''}:{},
    h(primitives.MarkdownText,{text:e.text,streaming:streaming,labels:labels}));
   e.wrapper=wrapper;
   e.root.render(wrapper);
  }
  function state(key){const row=document.getElementById(key);if(!row)return null;return {text:row.textContent,
    tags:row.querySelectorAll('span.dshAnnoReplyTag').length,
    stamp:row.getAttribute('data-dsh-anno-stamp'),
    streaming:!!row.querySelector('[data-streaming]'),
    strongs:row.querySelectorAll('strong').length,
    strongText:[...row.querySelectorAll('strong')].map(node=>node.textContent).join('|'),
    bareMarkers:(row.textContent.match(/[*][*]/g)||[]).length};}
  return {
   start(key,turn,text,ref){const row=rowFor(key,turn);const mountPoint=document.createElement('div');row.appendChild(mountPoint);
    const node=ref?{kind:'assistant-step',location:{turn},data:{status:'running',turn,blocks:[{kind:'text',text}]}}:null;
    if(node){nodes.set(key,node);snapshot.order.push(key);}
    const created={key,turn,text,mount:mountPoint,root:null,node};streamRows.set(key,created);mount(created);return state(key);},
   update(key,text){const e=streamRows.get(key);if(!e)return null;e.text=String(text);
    if(e.node)e.node.data.blocks=[{kind:'text',text:e.text}];render(e,true);return state(key);},
   settle(key){const e=streamRows.get(key);if(!e)return null;if(e.node){e.node.data.status='settled';}
    render(e,false);return state(key);},
   state,
   remove(key){const row=document.getElementById(key);if(row)row.remove();streamRows.delete(key);}
  };
 })();
 window.fixtureRunShortcut=(target)=>{if(!shortcutCommand)return {status:'missing',reason:'not registered'};const result=shortcutCommand.resolve({target:target||{}});if(result&&result.status==='handled'&&typeof result.run==='function')result.run();return {status:result&&result.status||'none',reason:result&&result.reason||''};};
 document.getElementById('dispose').onclick=()=>{for(const fn of effects.reverse())fn();sidebarRoot?.unmount();nativeRoot?.unmount();record.disposed=true;document.getElementById('status').textContent='DISPOSED';};
 // Expose read-only measurements / deliberate codec probes, never a production context.
 window.fixtureState=()=>({store:JSON.parse(localStorage.getItem('dsh-annotate/v1/synthetic-app')||'{"items":[]}'),draft:draft.value,occurrences,record});
 const probes=document.createElement('button');probes.id='probe-note-codec';probes.textContent='检查私有笔记 codec';probes.onclick=async()=>{record.noteCodec=await source.codec.serialize('N1-1');record.noteClipboard=source.codec.clipboardText('N1-1');document.getElementById('evidence').textContent=JSON.stringify({noteCodec:record.noteCodec,noteClipboard:record.noteClipboard});};document.querySelector('header').append(probes);
 await import('/plugin.js');
 // Degradation boot switch (?nomarkdown=1): drop the official primitives module
 // from the synthetic module loader before the plugin receives its context, so
 // markdownMount()/reader cannot resolve MarkdownText and must degrade to host
 // plain text without throwing. The fixture keeps its own local primitives
 // reference above, so the rest of the page (assistant source, composer, ...)
 // still works. Task-3 uses this to prove the fallback path.
 const noMarkdown=new URL(location.href).searchParams.get('nomarkdown')==='1';window.fixtureNoMarkdown=noMarkdown;
 if(noMarkdown){delete window.fixtureModules['@deepseek-ai/dsh-client-ui-primitives'];delete window.fixtureModules['@deepseek-ai/dsh-client-ui-primitives/client'];record.noMarkdown=true;}
 window.fixturePlugin.apply(ctx);
 document.getElementById('status').textContent='READY v'+document.documentElement.dataset.dshAnnotateVersion+' / '+(nativeMode?'public registry + fake host':'fallback mouseup')+' / synthetic only';
}catch(e){record.errors.push(String(e));document.getElementById('status').textContent='FAILED: '+e;}
