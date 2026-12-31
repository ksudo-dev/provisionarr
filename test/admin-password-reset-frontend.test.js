const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function fixture(role='user'){
  const calls=[],toasts=[],elements=new Map(),submit={disabled:false},button={dataset:{resetUser:'target'},isConnected:true,focus(){this.focused=true;}},listeners={};
  const field=()=>({value:'',focus(){this.focused=true;}});
  const form={elements:{newPassword:field(),confirmPassword:field()},querySelector:()=>submit,reset(){this.elements.newPassword.value='';this.elements.confirmPassword.value='';}};
  const dialog={open:false,attributes:{},setAttribute(name,value){this.attributes[name]=value;},querySelector(selector){if(selector==='form')return form;if(!elements.has(selector))elements.set(selector,{textContent:''});return elements.get(selector);},addEventListener(name,handler){listeners[name]=handler;},showModal(){this.open=true;},close(){this.open=false;listeners.close();},remove(){this.removed=true;}};
  const context=vm.createContext({document:{createElement:()=>dialog,body:{append(){dialog.appended=true;}}},$$:()=>[button],encodeURIComponent,api:async(url,options)=>{calls.push({url,body:JSON.parse(options.body),method:options.method});},showToast:text=>toasts.push(text)});
  const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
  vm.runInContext(source.slice(source.indexOf('function bindUserPasswordReset('),source.indexOf('function bindSettings(')),context);
  context.bindUserPasswordReset([{id:'target',role,displayName:'Target <User>',username:'target'}]);
  return {button,dialog,form,submit,elements,calls,toasts,submitForm:()=>form.onsubmit({preventDefault(){}})};
}

test('reset dialog identifies the user, rejects mismatched passwords and clears submitted secrets',async()=>{
  const app=fixture();app.button.onclick();
  assert.equal(app.dialog.open,true);assert.equal(app.dialog.attributes['aria-labelledby'],'reset-password-title');
  assert.equal(app.elements.get('#reset-password-user').textContent,'For Target <User> (@target)');
  assert.equal(app.form.elements.newPassword.focused,true);
  app.form.elements.newPassword.value='fixture-password';app.form.elements.confirmPassword.value='different';
  await app.submitForm();assert.equal(app.calls.length,0);assert.match(app.elements.get('#reset-password-error').textContent,/do not match/);
  app.form.elements.confirmPassword.value='fixture-password';await app.submitForm();
  assert.deepEqual(app.calls,[{url:'/api/admin/users/target/password',method:'PUT',body:{newPassword:'fixture-password'}}]);
  assert.equal(app.dialog.open,false);assert.equal(app.dialog.removed,true);assert.equal(app.button.focused,true);
  assert.equal(app.form.elements.newPassword.value,'');assert.equal(app.form.elements.confirmPassword.value,'');
});

test('cancel clears fields without a reset and owner accounts cannot open the dialog',()=>{
  const app=fixture();app.button.onclick();app.form.elements.newPassword.value='discard-this';
  app.elements.get('[data-cancel-reset]').onclick();assert.equal(app.calls.length,0);assert.equal(app.form.elements.newPassword.value,'');
  const owner=fixture('owner');owner.button.onclick();assert.equal(owner.dialog.appended,undefined);
});
