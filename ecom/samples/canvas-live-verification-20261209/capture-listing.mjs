import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium,expect } from '@playwright/test';
import { checkToolchain } from '../../../tools/toolchain/check.mjs';
checkToolchain();
const path=(name)=>fileURLToPath(new URL(name,import.meta.url));
const [imageSession, listingSession]=JSON.parse(await readFile(path('session-ids.json')));
assert.notEqual(imageSession,listingSession);
const executablePath=[chromium.executablePath(),'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser=await chromium.launch({executablePath});
const page=await browser.newPage({viewport:{width:1440,height:960},acceptDownloads:true});
page.setDefaultTimeout(12000);
const id=(name)=>page.getByTestId(name);
const root=id('canvas-studio-page');
const frames={images:[],listing:[]};
const services=[];
const errors=[];
page.on('pageerror',error=>{errors.push(error.message);console.log('PAGE ERROR',error.message)});
page.on('console',msg=>{if(msg.type()==='error')console.log('CONSOLE',msg.text())});
page.on('response',async response=>{
 if (!/\/api\/client-modules\/(service|effect)$/.test(response.url())) return;
 const {service,sessionId}=response.request().postDataJSON();
 services.push({service,sessionId,status:response.status()});
 if(service==='canvas.asset'){const a=(await response.json()).output; console.log('CHUNK',a&&Object.keys(a),a?.offset,a?.length,a?.base64?.length,a?.done,a?.base64&&/^[A-Za-z0-9+/=]+$/.test(a.base64));}
 if(!response.ok()) {
  const body=await response.json().catch(()=>null);
  console.log('SERVICE FAILED',service,response.status(),body?.error?.data?.code??'');
 }
});
async function frame(flow,caption,durationMs=1200){
 const file=path(`frames/${flow}-${String(frames[flow].length+1).padStart(2,'0')}.png`);
 await page.screenshot({path:file,animations:'disabled'});
 frames[flow].push({path:file,caption,durationMs});
 console.log(flow,caption);
}
async function open(sessionId){
 await page.addInitScript(()=>{addEventListener('securitypolicyviolation',e=>console.error('CSP',e.effectiveDirective,e.blockedURI.slice(0,24))); const atobImpl=window.atob; window.atob=(value)=>{try{return atobImpl(value)}catch(e){console.error('ATOB',value?.length);throw e}}});
 await page.goto(`http://127.0.0.1:4190/?session=${encodeURIComponent(sessionId)}`);
 const skip=id('first-run-skip');
 if(await skip.isVisible()) await skip.click();
 await id('home-entry-canvas-studio').click();
 await expect(root).toBeVisible();
 await page.waitForFunction(()=>!document.querySelector('.cs-loading'));
}
async function importImage(name){
 const opener=await id('canvas-empty-state').isVisible()?'canvas-welcome-import-assets':'canvas-import-btn';
 await id(opener).click();
 await id('canvas-import-tab-images').click();
 await id(`canvas-import-img-${name}`).click();
 if(name.includes('window-morning')){
   await page.locator('[data-node-kind=image] .cs-artboard__header').first().click({position:{x:35,y:12}});
   await id('canvas-inspector-view-original').click();
   await page.waitForTimeout(1500); console.log('LIGHTBOX', await id('canvas-lightbox').innerText());
 }
 const node=page.locator('[data-node-kind="image"]').filter({has:page.locator(`[title="${name}"]`)});
 await expect.poll(()=>page.locator('[data-node-kind="image"] img').evaluateAll(imgs=>imgs.filter(i=>i.complete&&i.naturalWidth>0).length)).toBeGreaterThan(0);
 return node;
}
async function fit(){
 await id('canvas-more-btn').click();
 await id('canvas-fit-btn').click();
 await page.waitForTimeout(450);
}
try {
 await open(listingSession);
 await id('canvas-new-btn').click();
 await expect(page.locator('.react-flow__node')).toHaveCount(0);
 const listingCanvas=await id('canvas-selector').inputValue();
 await id('canvas-import-btn').click();
 await frame('listing','Session B - select the real PeakStride Listing draft');
 await id('canvas-import-draft-real-s1-peakstride').click();
 await expect(page.locator('[data-node-kind="html"] iframe').first()).toBeVisible();
 const pdp=page.locator('[data-node-kind="html"] iframe').first();
 await expect(pdp).toHaveAttribute('sandbox','allow-same-origin');
 await expect(pdp.contentFrame().locator('body')).toContainText('PeakStride');
 await fit();
 await frame('listing','Imported Listing HTML preview and copy cards');
 const picker=page.waitForEvent('filechooser');
 await id('canvas-upload-btn').click();
 await (await picker).setFiles(path('workspace/ecom/drafts/real-s1-peakstride/listing-preview.md'));
 const doc=page.locator('[data-node-kind="note"]').filter({hasText:'listing-preview.md'});
 await expect(doc).toContainText('PeakStride');
 await fit();
 await frame('listing','Import the real Markdown draft as an editable note');
 await fit();

 await open(listingSession);
 await id('canvas-selector').selectOption(listingCanvas);
 await expect(doc).toContainText('PeakStride');
 await expect(page.locator('[data-node-kind="html"] iframe').first()).toBeVisible();
 await frame('listing','Reload confirms the Listing assets were saved',1800);
 assert.ok(services.some(entry=>entry.sessionId===listingSession&&entry.service==='canvas.import'&&entry.status===200));
 assert.deepEqual(errors,[]);
 await writeFile(path('host-result.json'),JSON.stringify({node:process.version, listingCanvas,services,errors,agentTurns:0,paidCalls:0,actualSpendRmb:0},null,2));
} catch(e) {
 console.log('DOM', (await root.innerText()).slice(-1800));
 console.log('SERVICES',JSON.stringify(services.map(({service,status})=>({service,status}))));
 await page.screenshot({path:path('frames/listing-failure.png')});
 throw e;
} finally {
 await writeFile(path('gif-manifest.json'),JSON.stringify({gifs:Object.entries(frames).filter(([,entries])=>entries.length>1).map(([flow,entries])=>({output:path(`${flow}-host-workflow.gif`),maxWidth:1120,frames:entries}))},null,2));
 await browser.close();
}





