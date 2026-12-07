// Preloaded only in the isolated test server. Test keys never leave the machine.
const originalFetch=globalThis.fetch;
globalThis.fetch=(url,options)=>{
  if(url!=='https://api.deepseek.com/chat/completions')return originalFetch(url,options);
  if(options.headers.Authorization!=='Bearer local-test-working-key')
    return Promise.resolve(new Response(null,{status:401}));
  const {messages}=JSON.parse(options.body);
  const input=JSON.parse(messages[1].content);
  return Promise.resolve(Response.json({choices:[{message:{content:input.补充要求?'注意孔位。':'先对准孔位，再开始打孔。'}}]}));
};
