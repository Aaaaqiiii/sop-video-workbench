import { mountPixelToggle } from './pixel-toggle/vanilla.js';

const themeKey='sop-mayi-theme';

function setTheme(theme){
  document.documentElement.dataset.theme=theme;
  const dark=theme==='dark';
  document.querySelector('meta[name="theme-color"]').content=dark?'#191919':'#f6f6f6';
}

const day=localStorage.getItem(themeKey)==='light';
setTheme(day?'light':'dark');
const appearance=mountPixelToggle(document.getElementById('appearance'),{
  checked:day,height:96,
  onCheckedChange(checked){
    const theme=checked?'light':'dark';
    setTheme(theme);
    localStorage.setItem(themeKey,theme);
  }
});
window.addEventListener('pagehide',event=>{if(!event.persisted)appearance.destroy();});

// Keep the browser's validation and put its explanation beside the field.
let fieldErrorNumber=0;
function clearFieldError(field){
  if(!field.dataset.validationMessage)return;
  const id=field.dataset.validationMessage;
  document.getElementById(id)?.remove();
  const other=(field.getAttribute('aria-describedby') || '').split(' ').filter(value=>value && value!==id);
  if(other.length)field.setAttribute('aria-describedby',other.join(' '));
  else field.removeAttribute('aria-describedby');
  field.removeAttribute('aria-invalid');
  delete field.dataset.validationMessage;
}

document.addEventListener('invalid',event=>{
  const field=event.target;
  if(!field.matches('.ui-field') || !field.getClientRects().length)return;
  clearFieldError(field);
  const message=document.createElement('span');
  message.className='field-error';
  message.id=field.id?'error-'+field.id:'field-error-'+(++fieldErrorNumber);
  message.textContent=field.validationMessage;
  field.setAttribute('aria-invalid','true');
  field.dataset.validationMessage=message.id;
  field.setAttribute('aria-describedby',[field.getAttribute('aria-describedby'),message.id].filter(Boolean).join(' '));
  field.after(message);
},true);
document.addEventListener('input',event=>{
  const field=event.target;
  if(field.validity?.valid)clearFieldError(field);
});
document.addEventListener('reset',event=>{
  event.target.querySelectorAll('[data-validation-message]').forEach(clearFieldError);
});
