import { mountPixelToggle } from './vanilla.js';
const toggle=mountPixelToggle(document.getElementById('host'));
const code='import { PixelToggle } from "./PixelToggle";\n\nexport default function App() {\n  return <PixelToggle />;\n}';
const feedback=document.getElementById('feedback'),manual=document.getElementById('manual');
document.getElementById('copy').addEventListener('click',async()=>{
  try{
    await navigator.clipboard.writeText(code);
    manual.hidden=true;feedback.textContent='示例已复制';
  }catch{
    manual.value=code;manual.hidden=false;manual.focus();manual.select();
    feedback.textContent='复制失败，可手动复制下方已选中的示例。';
  }
});
window.addEventListener('pagehide',event=>{if(!event.persisted)toggle.destroy();});
