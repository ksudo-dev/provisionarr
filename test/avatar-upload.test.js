const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function upload({readError=false,decodeError=false}={}) {
  const draws=[],canvas={width:0,height:0,getContext:()=>({drawImage:(...args)=>draws.push(args)}),toDataURL:()=>'data:image/jpeg;base64,/9j/'};
  const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
  const context=vm.createContext({
    Image:class {naturalWidth=800;naturalHeight=600;set src(value){queueMicrotask(()=>{if(decodeError||!value.startsWith('data:image/'))this.onerror();else this.onload();});}},
    FileReader:class {readAsDataURL(file){queueMicrotask(()=>{if(readError)this.onerror();else{this.result=`data:${file.type};base64,fixture`;this.onload();}});}},
    document:{createElement:()=>canvas},URL:{createObjectURL:()=> 'blob:blocked-by-image-policy',revokeObjectURL(){}},
  });
  vm.runInContext(source.slice(source.indexOf('function profileImage('),source.indexOf('function renderAccount(')),context);
  return {run:file=>context.profileImage(file),canvas,draws};
}

test('avatar upload works under the data-only local image policy and crops a small copy',async()=>{
  for(const type of ['image/png','image/jpeg','image/webp']){
    const app=upload();
    assert.equal(await app.run({type,size:100}),'data:image/jpeg;base64,/9j/');
    assert.equal(app.canvas.width,256);assert.equal(app.canvas.height,256);
    assert.deepEqual(app.draws[0].slice(1),[100,0,600,600,0,0,256,256]);
  }
});

test('avatar upload rejects unsupported, oversized, unreadable and corrupt files',async()=>{
  await assert.rejects(upload().run({type:'image/svg+xml',size:10}),/JPEG, PNG, or WebP/);
  await assert.rejects(upload().run({type:'image/png',size:9*1024*1024}),/smaller than 8 MB/);
  await assert.rejects(upload({readError:true}).run({type:'image/png',size:10}),/could not be read/);
  await assert.rejects(upload({decodeError:true}).run({type:'image/png',size:10}),/could not be read/);
});
