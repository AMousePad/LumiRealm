import { afterEach, expect, test } from 'bun:test';
import { frontendRuntime } from '../helpers/frontend-mutation-runtime.js';
import { clearWasmoonEngine } from '../../src/interpreter/lua-wasmoon.js';

afterEach(async () => { for (const mode of ['editInput', 'input']) await clearWasmoonEngine(mode); });

const rows = (f: ReturnType<typeof frontendRuntime>) => f.dto.messages.map(message => [message.id, message.content]);
const contents = (f: ReturnType<typeof frontendRuntime>) => f.dto.messages.map(message => message.content);
async function edit(body: string) {
  const f = frontendRuntime();
  await f.run(`listenEdit('editInput',function(id,text) ${body};return text end)`);
  expect(f.state.messages.map(message => message.content)).toEqual(contents(f).slice(1));
  expect(frontendRuntime(f.dto).state.messages.map(message => message.content)).toEqual(contents(f).slice(1));
  return f;
}

test.each(['edit', 'binding'])('replacing the chat with its own rows writes nothing through %s', async mode => {
  const f = frontendRuntime();
  const body = 'local rows=getFullChat(id);rows[1].time=999;setFullChat(id,rows)';
  if (mode === 'edit') {
    expect(await f.run(`listenEdit('editInput',function(id,text) ${body};return getChat(id,0).time..'|'..getChat(id,1).time end)`)).toBe('1700000000000|1700000005000');
  } else await f.run(`function onInput(id) ${body} end`, { kind: 'binding', binding: 'input' });
  expect(f.writes).toEqual([]);
});

test('known rows keep their message and time while others are removed or inserted around them', async () => {
  const removed = await edit('local r=getFullChat(id);table.remove(r,1);setFullChat(id,r)');
  expect(removed.writes).toEqual([{ kind: 'message.delete', id: 'user' }]);
  const inserted = await edit("local r=getFullChat(id);table.insert(r,2,{role='user',data='A'});table.insert(r,3,{role='char',data='B'});r[1].data='Edited';setFullChat(id,r)");
  expect(contents(inserted)).toEqual(['Greeting', 'Edited', 'A', 'B', 'Welcome']);
  expect(inserted.writes.map(write => write.kind)).toEqual(['message.edit', 'message.create', 'message.create']);
  expect(inserted.state.messages.map(message => message.createdAt)).toEqual([1700000000000, 0, 0, 1700000005000]);
  const role = await edit("local r=getFullChat(id);r[1].role='char';setFullChat(id,r)");
  expect(role.writes).toEqual([{ kind: 'message.edit', id: 'user', role: 'assistant' }]);
});

test('moved and repeated rows are stored in the requested order', async () => {
  const swapped = await edit('local r=getFullChat(id);setFullChat(id,{r[2],r[1]})');
  expect(contents(swapped)).toEqual(['Greeting', 'Welcome', 'Hello']);
  expect(swapped.state.messages.map(message => message.createdAt)).toEqual([1700000005000, 1700000000000]);
  const repeated = await edit('local r=getFullChat(id);setFullChat(id,{r[1],r[1],r[2]})');
  expect(contents(repeated)).toEqual(['Greeting', 'Hello', 'Hello', 'Welcome']);
  expect(rows(repeated).filter(([id]) => id === 'user')).toHaveLength(1);
  expect(contents(await edit('setFullChat(id,{})'))).toEqual(['Greeting']);
});

test('a row added and edited in one script is stored once', async () => {
  const f = await edit("addChat(id,'user','tail');local r=getFullChat(id);r[3].data='tail 2';table.insert(r,3,{role='char',data='mid'});setFullChat(id,r)");
  expect(contents(f)).toEqual(['Greeting', 'Hello', 'Welcome', 'mid', 'tail 2']);
});

test('replacement clears time while changing content and creating rows', async () => {
  const f = frontendRuntime();
  await f.run("listenEdit('editInput',function(id,text) setFullChat(id,{{role='user',data='Changed'},{role='char',data='Welcome'},{role='user',data='New'}});return text end)");
  expect(f.state.messages.map(message => [message.content, message.createdAt])).toEqual([['Changed', 0], ['Welcome', 0], ['New', 0]]);
});
