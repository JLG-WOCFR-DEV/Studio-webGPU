import assert from 'node:assert/strict';
import {createSubmissionBatch} from '../src/preview/submission-batch.js';
const seen=[],values=new Map();let submissions=0;
const queue={submit(commands){submissions++;for(const command of commands)command();},
 writeBuffer(buffer,value){values.set(buffer,value);},writeTexture(buffer,value){values.set(buffer,value);},
 copyExternalImageToTexture(buffer,value){values.set(buffer,value);},onSubmittedWorkDone(){return Promise.resolve();}};
const originalSubmit=queue.submit,originalWrite=queue.writeBuffer;
const backend={isWebGPUBackend:true,device:{queue},destroyTexture(buffer){values.delete(buffer);},
 initTimestampQuery(pool) {
   if (!pool.full) return;
   queue.submit([() => {
     assert.equal(pool.state, 'unmapped', 'the timestamp copy must be submitted before mapAsync');
     seen.push('resolve');
   }]);
   pool.state = 'pending';
 },
 copyTextureToBuffer(buffer){queue.submit([()=>seen.push(values.get(buffer))]);return Promise.resolve(seen.at(-1));}};
const batch=createSubmissionBatch({backend}),buffer={};
assert.equal(createSubmissionBatch({backend}),batch);
batch(()=>{queue.writeBuffer(buffer,1);queue.submit([()=>seen.push(values.get(buffer))]);queue.submit([()=>seen.push(values.get(buffer))]);queue.writeBuffer(buffer,2);queue.submit([()=>seen.push(values.get(buffer))]);});
assert.deepEqual(seen,[1,1,2]);assert.equal(submissions,2);
batch(()=>{queue.submit([()=>seen.push(values.get(buffer))]);backend.destroyTexture(buffer);});
assert.equal(seen.at(-1),2);assert.equal(values.has(buffer),false);
batch(()=>{queue.writeTexture(buffer,3);queue.submit([()=>seen.push(values.get(buffer))]);queue.copyExternalImageToTexture(buffer,4);batch(()=>queue.submit([()=>seen.push(values.get(buffer))]));});
assert.deepEqual(seen.slice(-2),[3,4]);
let read;batch(()=>{queue.submit([()=>values.set(buffer,5)]);read=backend.copyTextureToBuffer(buffer);});assert.equal(await read,5);
assert.throws(()=>batch(()=>{queue.submit([()=>seen.push(6)]);throw Error('draw failed');}),/draw failed/);
assert.equal(seen.at(-1),6);assert.equal(queue.submit,originalSubmit);assert.equal(queue.writeBuffer,originalWrite);
// The preview backend resolves a full timestamp pool from inside pass setup.
// mapAsync makes the result buffer unavailable as soon as the copy has been submitted.
const timestampPool = { full: false, state: 'unmapped' };
const before = submissions;
batch(() => {
  queue.submit([() => seen.push('first pass')]);
  backend.initTimestampQuery(timestampPool);
  queue.submit([() => seen.push('second pass')]);
  assert.equal(submissions, before, 'ordinary timestamp allocation should keep both passes batched');
  timestampPool.full = true;
  backend.initTimestampQuery(timestampPool);
  queue.submit([() => seen.push('next pass')]);
});
assert.deepEqual(seen.slice(-4), ['first pass', 'second pass', 'resolve', 'next pass']);
const sealed=Object.freeze({submit(){}});let called=false;createSubmissionBatch({backend:{isWebGPUBackend:true,device:{queue:sealed}}})(()=>{called=true;});assert.equal(called,true);
console.log('PASS submission batching: uniform/texture ordering, destruction, readback, nested render, error cleanup, non-writable fallback');
