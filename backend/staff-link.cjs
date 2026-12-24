const {readFileSync}=require('node:fs');

async function requestStaff(action,fields={}){
  const tokenPath=process.env.TXTUR_PROJECT_SERVICE_TOKEN_FILE;
  const host=process.env.TXTUR_PROJECT_SERVICE_URL;
  if(!tokenPath||!host)throw Error('Connect the central Thread staff service.');
  const token=readFileSync(tokenPath,'utf8').trim();
  const response=await fetch(new URL('/staff',host),{
    method:'POST',headers:{'Content-Type':'application/json','X-TXTUR-Project-Service':token},
    body:JSON.stringify({action,...fields}),signal:AbortSignal.timeout(5000)
  });
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'Staff authentication failed.');
  return result;
}
module.exports={requestStaff};
