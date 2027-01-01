import ts from 'typescript';
import { LuaFactory } from 'wasmoon';
import assert from 'node:assert/strict';
import { makeRisuTriggerRuntime } from '../../src/interpreter/runtime';
import { execute, clearLuaEngines } from '../helpers/lua-bridge.js';
import { runListenEditChain } from '../../src/interpreter/listen-edit';
import { makeLuaDivergenceHost } from '../helpers/lua-risu-divergence';
import { basicTriggerContext } from '../helpers/trigger-runtime';

const risuDir = process.env.RISUAI_DIR;
if (!risuDir) throw new Error('Set RISUAI_DIR to the Risu checkout.');
const revision = Bun.spawnSync(['git', '-C', risuDir, 'rev-parse', 'HEAD']).stdout.toString().trim();
if (revision !== 'c39132e74800087086718516d1dd130a71b0fd5b') throw new Error('The Risu oracle revision changed; review its caller contracts first.');
const source = await Bun.file(risuDir + '/src/ts/process/scriptings.ts').text();
const ast = ts.createSourceFile('scriptings.ts', source, ts.ScriptTarget.Latest, true);
const stripped = ast.statements.filter(s => !ts.isImportDeclaration(s) && !(ts.isClassDeclaration(s) && s.name?.text === 'PyodideContext')).map(s => s.getFullText(ast)).join('\n').replace(/^export /gm, '');
const mutex = (await Bun.file(risuDir + '/src/ts/mutex.ts').text()).replace(/^export /gm, '');
const compiled = new Bun.Transpiler({ loader: 'ts' }).transformSync(mutex + '\n' + stripped);
const factory = new LuaFactory();
await factory.mountFile('json.lua', await Bun.file(risuDir + '/public/lua/json.lua').text());
const wrapperStart = source.indexOf('return `', source.indexOf('function luaCodeWrapper(code:string)')) + 8;
assert.equal((await Bun.file('src/interpreter/lua-wrapper.lua').text()).replace(/\r\n/g, '\n').trimEnd(), source.slice(wrapperStart, source.indexOf('${code}', wrapperStart)).replace(/\r\n/g, '\n').trimEnd());

export function oracle(parse?: (text: string, options: unknown) => string) {
  const chat: any = { message: [{ role: 'user', data: 'Hello', time: 1700000000000, chatId: 'user' }, { role: 'char', data: 'Welcome', time: 1700000005000, chatId: 'reply' }], scriptstate: { $x: '2' } };
  const char: any = { type: 'character', name: 'Character', desc: 'Description', firstMessage: 'Greeting', alternateGreetings: ['Alt 0', 'Alt 1'], chatPage: 0, chats: [chat], triggerscript: [] };
  const db = { characters: [char] }; const errors: string[] = [];
  const env: any = {
    factory, getCurrentCharacter: () => char, getCurrentChat: () => chat,
    getChatVar: (key: string) => String(chat.scriptstate['$' + key] ?? 'null'),
    setChatVar: (key: string, value: unknown) => { const changed = chat.scriptstate['$' + key] !== value; chat.scriptstate['$' + key] = value; return changed; },
    getGlobalChatVar: () => 'null', getModuleTriggers: () => [],
    risuChatParser: parse ?? ((text: string) => text.replaceAll('{{char}}', char.name)),
    getDatabase: () => db, DBState: { db }, get: () => 0, selectedCharID: 0,
    v4: () => crypto.randomUUID(), console: { log() {}, error: (error: unknown) => errors.push(String(error)) },
  };
  const api = new Function(...Object.keys(env), '"use strict";\n' + compiled + '\nluaFactory=factory; return { runScripted,runLuaEditTrigger,close:()=>{for(const state of ScriptingEngines.values())state.engine?.global.close()} };')(...Object.values(env));
  return { ...api, chat, char, errors };
}

if (import.meta.main) {
  const cases = [
    `function onStart(id) return _VERSION..'|'..tostring(math.maxinteger) end`,
    `onStart=async(function(id) return false end)`,
    `function onStart(id) local list={'b','a'}; table.sort(list,function(a,b) return cbs(a)<cbs(b) end); return table.concat(list) end`,
    `local n=cbs('{{char}}'); function onStart(id) return n end`,
    `function onStart(id) setName(id,'changed'); return getName(id)..'|'..cbs('{{char}}') end`,
    `function onStart(id) setChatVar('forged','x','no'); return getChatVar(id,'x') end`,
    `function onStart(id) return getChat(id,-0.5).data..'|'..getRecentChats(id,1)[1].data end`,
    `function onStart(id) return type(setStateChanged(id,'x',1))..'|'..type(setStateChanged(id,'x',1)) end`,
    `function onStart(id) stopChat(id) end`,
    `function onStart(id) local ok=pcall(getState,id,'x');return ok end`,
    `function onStart(id) return getCharacterFirstMessage(id)..'|'..getCharacterFirstMessage(id,-1)..'|'..getCharacterFirstMessage(id,0)..'|'..getCharacterFirstMessage(id,1)..'|'..getCharacterFirstMessage(id,2)..'|'..getCharacterFirstMessage(id,0.5) end`,
    ...[
      `setFullChat(id,getFullChat(id))`,
      `local r=getFullChat(id);r[1].data='changed';r[1].time=5;setFullChat(id,r)`,
      `local r=getFullChat(id);table.insert(r,2,{role='user',data='mid'});setFullChat(id,r)`,
      `local r=getFullChat(id);table.remove(r,1);setFullChat(id,r)`,
      `local r=getFullChat(id);setFullChat(id,{r[1],r[1],r[2]})`,
      `local r=getFullChat(id);r[2].role='system';r[1].data=nil;setFullChat(id,r)`,
      `setFullChat(id,{});`,
      `addChat(id,'user','tail');local r=getFullChat(id);r[3].data='tail2';setFullChat(id,r)`,
    ].map(body => `function onStart(id) ${body}; local fields='';for _,m in ipairs(getFullChat(id)) do fields=fields..m.role..tostring(m.data)..tostring(m.time)..tostring(m.chatId)..';' end return fields..getFullChatMain(id)..getRecentChatsMain(id,2)..getChatMain(id,0) end`),
    // The host stores a moved row under a new id and reuses rows for unknown ids, so only content, role and time are comparable.
    ...[
      `local r=getFullChat(id);r[2].chatId='unknown';setFullChat(id,r)`,
      `setFullChat(id,{{role='char',data='Hello'},{role='user',data='Welcome'}})`,
      `setFullChatMain(id,'[{"role":"user","data":null},{"role":"char","data":false},{"role":"char","data":"x","chatId":"reply"}]')`,
      `local r=getFullChat(id);setFullChat(id,{r[2],r[1]})`,
      `local r=getFullChat(id);setFullChat(id,{{role='user',data='new'},r[2],r[1],{role='char',data='end'}})`,
    ].map(body => `function onStart(id) ${body};local out='';for _,m in ipairs(getFullChat(id)) do out=out..m.role..tostring(m.data)..tostring(m.time)..';' end return out end`),
    `function onStart(id) cutChat(id,0,1);return getCharacterLastMessage(id) end`,
  ];
  let count = 0;
  for (const code of cases) {
    const r = oracle(); const host = makeLuaDivergenceHost(); await clearLuaEngines();
    for (let i=0;i<2;i++) {
      const expected = await r.runScripted(code,{mode:'start'});
      const rt=await makeRisuTriggerRuntime(host.api,{characterId:'test-character'}, {require:async()=>({execute})}, {
        binding:'start', characterId:'test-character', templateContext:basicTriggerContext,
      });
      const actual=await rt.runLua(code);await rt.flush();
      // Risu never gives an added row an id, the host does once it is stored.
      const visible=typeof actual==='string'?actual.replace(/,"chatId":"sent-\d+"/g,'').replace(/sent-\d+;/g,'nil;'):actual;
      assert.deepEqual({res:visible,stopSending:rt.stopSending},{res:expected.res,stopSending:expected.stopSending},code);
      count++;
    }
    r.close();
  }
  for (const mode of ['editDisplay','editInput','editOutput','editRequest'] as const) {
    for(const codes of [
      ["function callListenMain() return 'invalid JSON' end"],
      ["function callListenMain() return false end"],
      [`listenEdit('${mode}',function(id,v) setChatVar(id,'x','7');return v end)`, `listenEdit('${mode}',function(id,v) return getChatVar(id,'x') end)`],
      [`listenEdit('${mode}',function(id,v) return 'first' end)`, "error('chunk')", `listenEdit('${mode}',function(id,v) return 'last' end)`],
      [`listenEdit('${mode}',function(id,v) return 'first' end)`, `listenEdit('${mode}',function(id,v) error('callback') end)`, `listenEdit('${mode}',function(id,v) return v..'last' end)`],
      [`listenEdit('${mode}',function(id,v) setChat(id,0,'changed'); return getChatData(id,0)..'|'..type(getDescription(id)) end)`],
      [`listenEdit('${mode}',function(id,v) setDescription(id,'changed'); return getDescription(id) end)`],
      [`listenEdit('${mode}',function(id,v) return 5 end)`],
      [`listenEdit('${mode}',function(id,v) end)`],
      [`listenEdit('${mode}',function(id,v) return {1,2} end)`, `listenEdit('${mode}',function(id,v) return v end)`],
      [`listenEdit('${mode}',function(id,v) return type(v) end)`],
      [`listenEdit('${mode === 'editInput' ? 'editOutput' : 'editInput'}',function(id,v) return 'other' end)`],
      [`function onStart(id) end`],
      [`n=0; listenEdit('${mode}',function(id,v) n=n+1;return tostring(n) end)`,'',`n=0; listenEdit('${mode}',function(id,v) n=n+1;return tostring(n) end)`],
    ]) {
      const r=oracle(); const host=makeLuaDivergenceHost(); await clearLuaEngines();
      r.char.triggerscript=codes.map(code=>({effect:[{type:'triggerlua',code}]}));
      const input:any=mode==='editRequest'?[{role:'user',content:'Input'}]:'Input';
      const expected=await r.runLuaEditTrigger(r.char,mode,input,{});
      const actual=await runListenEditChain(codes.map(luaCode=>({source:{effect:[{type:'triggerlua'}]},luaCode})),mode,input,{},host.api,{characterId:'test-character'},{require:async()=>({execute})},{characterId:'test-character',preloaded:host.preloaded,templateContext:basicTriggerContext});
      assert.deepEqual(actual,expected,JSON.stringify({mode,codes}));
      assert.deepEqual(host.metadata.chat_variables,Object.fromEntries(Object.entries(r.chat.scriptstate).map(([k,v])=>[k.slice(1),v])));
      count++;r.close();
    }
  }
  console.log(JSON.stringify({source:revision,checks:count,passed:true,wrapperVerbatim:true}));
}
