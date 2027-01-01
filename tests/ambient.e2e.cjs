const assert=require('node:assert/strict');
const {once}=require('node:events');
const {chromium,webkit,devices}=require('playwright');
const fixture=require('./ambient-fixture.cjs');
Object.assign(process.env,{HOST:'127.0.0.1',DATABASE_PATH:':memory:',NODE_ENV:'production',JWT_SECRET:crypto.randomUUID(),GEMINI_API_KEY:'test-only',GEMINI_API_KEYS:''});
const {createHttpServer}=require('../server/dist/index');
const {setGeminiTransportForTesting}=require('../server/dist/ai/geminiClient');
const server=createHttpServer();
let calls=0;
setGeminiTransportForTesting({
 async generateContent(){
  calls++;
  await new Promise(resolve=>setTimeout(resolve,450));
  const body=fixture();
  body.financial_health_tip.description='Your 100 out of 100 health score is perfect.';
  return {text:JSON.stringify(body),candidates:[{content:{role:'model',parts:[{text:'{}'}]}}],functionCalls:[]};
 }
});
async function check(mobile,baseURL){
 const browser=await (mobile?webkit:chromium).launch(mobile?{}:{channel:'chrome'});
 try {
 const page=await browser.newPage({baseURL,...(mobile?devices['iPhone 13']:{viewport:{width:1440,height:900}})});
 page.setDefaultTimeout(8000);
 const email=crypto.randomUUID()+'@example.org',password=crypto.randomUUID();
 const signup=await page.request.post('/api/auth/signup',{data:{name:'QA',email,password,monthlyAllowance:4000,isOnboarded:true}});
 const {token}=await signup.json();
 const headers={authorization:'Bearer '+token};
 assert.ok((await page.request.patch('/api/ai/settings',{headers,data:{consentAccepted:true}})).ok());
 assert.ok((await page.request.post('/api/expenses',{headers,data:{amount:100,category:'food'}})).ok());
 const before=calls;
 await page.goto('/login');
 await page.locator('input[type=email]').fill(email);
 await page.locator('input[type=password]').fill(password);
 await page.locator('button[type=submit]').click();
 await page.getByText('Welcome to BreadBuddy').waitFor();
 await page.getByRole('status',{name:'Loading insight'}).first().waitFor();
 await page.getByText(/Watch your daily safe spend/).first().waitFor();
 await page.getByText('Start my journey',{exact:true}).click();
 await page.getByText('98/100',{exact:true}).first().waitFor();
 await page.getByText(/Hold discretionary spending/).first().waitFor();
 assert.doesNotMatch(await page.locator('body').innerText(),/100 out of 100/);
 const first=calls;
 await page.reload();
 await page.getByText(/Hold discretionary spending/).first().waitFor();
 await page.waitForTimeout(650);
 assert.equal(calls,first,'reload used provider');
 let attempts=0;
 await page.route('**/api/ai/ambient?*',route=>++attempts===1 ? route.fulfill({status:503,json:{error:'Offline'}}):route.continue());
 await page.goto('/dashboard?tab=aibro');
 await page.getByText('Retry insight').first().waitFor();
 await page.waitForTimeout(650);
 assert.equal(attempts,1,'automatic retry loop');
 await page.getByText('Retry insight').first().click();
 await page.getByTestId('financial-insights').waitFor();
 const after=calls;
 await page.goto('/dashboard');
 await page.getByText(/Hold discretionary spending/).first().waitFor();
 await page.waitForTimeout(650);
 assert.equal(calls,after,'navigation used provider');
 console.log(mobile?'WebKit mobile':'Chrome desktop',{initial:first-before,reload:0,retry:after-first,return:0});
 }finally{await browser.close()}
}
(async()=>{
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port;
 for(const mobile of [false,true])await check(mobile,url);
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close());
