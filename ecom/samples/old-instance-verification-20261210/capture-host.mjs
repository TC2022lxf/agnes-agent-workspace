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
const executablePath=[chromium.executablePath(),'C:/Users/xulin/AppData/Local/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-win64/chrome-headless-shell.exe','C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser=await chromium.launch({executablePath});
const page=await browser.newPage({viewport:{width:1440,height:960},acceptDownloads:true});
page.setDefaultTimeout(12000);
const id=(name)=>page.getByTestId(name);
const root=id('canvas-studio-page');
const frames={images:[],listing:[]};
const services=[];
const errors=[];
page.on('pageerror',error=>{errors.push(error.message);console.log('PAGE ERROR',error.message)});
page.on('console',msg=>{if(msg.type()==='error')console.log('CONSOLE',msg.text().split(' Either')[0].replace(/'nonce-[^']+'/g,'[nonce]'))});
page.on('response',async response=>{
 if (!/\/api\/client-modules\/(service|effect)$/.test(response.url())) return;
 const {service,sessionId}=response.request().postDataJSON();
 services.push({service,sessionId,status:response.status()});
 if(service==='canvas.asset'){const a=(await response.json()).output; console.log('CHUNK',Date.now(),a?.offset,a?.length,a?.done);}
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
 await page.goto(`http://127.0.0.1:4177/?session=${encodeURIComponent(sessionId)}`);
 const skip=id('first-run-skip');
 if(await skip.isVisible()) await skip.click();
 await id('home-entry-canvas-studio').click();
 await expect(root).toBeVisible();
 await expect(id('canvas-selector').locator('option').first()).toBeAttached({timeout:20000});
 await page.waitForFunction(()=>!document.querySelector('.cs-loading'));
 await page.waitForLoadState('networkidle');
}
async function importImage(name){
 const opener=await id('canvas-empty-state').isVisible()?'canvas-welcome-import-assets':'canvas-import-btn';
 await id(opener).click();
 await id('canvas-import-tab-images').click();
 await id(`canvas-import-img-${name}`).click();
 if(name.includes('window-morning')){
   console.log('Waiting for all chunks of the large image');
 }
 const node=page.locator('[data-node-kind="image"]').filter({has:page.locator(`[title="${name}"]`)});
 const start=Date.now();
 await expect.poll(()=>node.locator('img').evaluateAll(imgs=>imgs[0]?.naturalWidth||0),{timeout:55000}).toBeGreaterThan(0);
 console.log('THUMBNAIL',name,Date.now()-start,await node.locator('img').evaluate(img=>[img.naturalWidth,img.naturalHeight]));
 await expect.poll(()=>node.locator('img').evaluate(img=>Math.max(img.naturalWidth,img.naturalHeight))).toBeLessThanOrEqual(720);
 return node;
}
async function fit(){
 await id('canvas-more-btn').click();
 await id('canvas-fit-btn').click();
 await page.waitForTimeout(450);
}
async function newCanvas(){
 const selector=id('canvas-selector');
 const existing=await selector.locator('option').evaluateAll(rows=>rows.map(row=>row.value));
 const response=page.waitForResponse(r=>r.ok() && r.request().method()==='POST' && r.url().endsWith('/api/client-modules/effect') && r.request().postDataJSON()?.service==='canvas.create');
 await id('canvas-new-btn').click();
 const {output}=await (await response).json();
 const created=output?.canvas?.canvasId;
 assert.ok(created && !existing.includes(created),'canvas.create must return a fresh ID');
 await expect(selector.locator(`option[value="${created}"]`)).toHaveCount(1,{timeout:25000});
 if(await selector.inputValue()!==created){
  console.log('CREATE_SELECTION_REVERTED',created,await selector.inputValue());
  await selector.selectOption(created);
 }
 await expect(selector).toHaveValue(created,{timeout:25000});
 await expect(page.locator('.react-flow__node')).toHaveCount(0);
 if(await id('canvas-chat-drawer').isVisible()) await id('canvas-chat-toggle').click();
 return created;
}
try {
 await open(imageSession);
 await frame('images','Session A - Canvas Studio in the Agnes workbench');
 const imageCanvas=await newCanvas();
 const largeNode=await importImage('ceramic-cup-window-morning.png');
 await importImage('ceramic-cup-white-hero.png');
 await expect.poll(()=>page.locator('[data-node-kind="image"] img').evaluateAll(imgs=>imgs.filter(i=>i.complete&&i.naturalWidth>0).length)).toBe(2);
 await fit();
 await frame('images','Two real product images with loaded thumbnails');
 await largeNode.locator('.cs-artboard__header').click({position:{x:35,y:12}});
 await expect(id('canvas-inspector')).toBeVisible();
 await frame('images','Inspect selected image and its original dimensions');
 await id('canvas-immersive-toggle').click();
 await expect(root).toHaveClass(/is-immersive/);
 const box=await root.boundingBox();
 assert.equal(Math.round(box.width),1440);
 assert.equal(Math.round(box.height),960);
 await frame('images','Immersive canvas fills the real workbench');
 await id('canvas-inspector-view-original').click();
 await expect(id('canvas-lightbox')).toBeVisible();
 await expect.poll(()=>page.locator('.cs-lightbox-img').evaluate(i=>i.complete&&Math.max(i.naturalWidth,i.naturalHeight)>720)).toBe(true);
 await frame('images','Open full-resolution original',1800);
 const completed=page.waitForEvent('download');
 await id('canvas-lightbox-download').click();
 const downloaded=await completed;
 const expected=await readFile(path('../../../generated-images/'+downloaded.suggestedFilename()));
 assert.deepEqual(await readFile(await downloaded.path()),expected);
 await page.keyboard.press('Escape');
 await expect(id('canvas-lightbox')).toBeHidden();
 await expect(root).toHaveClass(/is-immersive/);
 await page.keyboard.press('Escape');
 await expect(root).not.toHaveClass(/is-immersive/);
 await frame('images','Original download verified byte for byte');
 await open(listingSession);
 const listingCanvas=await newCanvas();
 assert.notEqual(imageCanvas,listingCanvas);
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
 await (await picker).setFiles(path('../../../ecom/drafts/real-s1-peakstride/listing-preview.md'));
 const doc=page.locator('[data-node-kind="note"]').filter({hasText:'listing-preview.md'});
 await expect(doc).toContainText('PeakStride');
 await fit();
 await frame('listing','Import the real Markdown draft as an editable note');
 await importImage('latte-minimal-wood-cookie.png');
 await fit();
 await frame('listing','Listing HTML, Markdown and an image on one canvas');
 await expect(id('canvas-selector')).toHaveValue(listingCanvas);
 await open(listingSession);
 await expect(id('canvas-selector').locator(`option[value="${listingCanvas}"]`)).toHaveCount(1,{timeout:25000});
 await id('canvas-selector').selectOption(listingCanvas);
 await expect(doc).toContainText('PeakStride');
 await expect(page.locator('[data-node-kind="html"] iframe').first()).toBeVisible();
 await frame('listing','Reload confirms the Listing assets were saved',1800);
 assert.ok(services.some(entry=>entry.sessionId===imageSession&&entry.service==='canvas.import'&&entry.status===200));
 assert.ok(services.some(entry=>entry.sessionId===listingSession&&entry.service==='canvas.import'&&entry.status===200));
 assert.deepEqual(errors,[]);
 await writeFile(path('host-result.json'),JSON.stringify({node:process.version, imageCanvas,listingCanvas,services,errors,agentTurns:0,paidCalls:0,actualSpendRmb:0,download:{name:downloaded.suggestedFilename(),bytes:expected.length}},null,2));
} catch(e) {
 console.log('ROOT_EXISTS', await root.count());
 console.log('SERVICES',JSON.stringify(services.map(({service,status})=>({service,status}))));
 await page.screenshot({path:path('frames/failure.png')});
 throw e;
} finally {
 await writeFile(path('gif-manifest.json'),JSON.stringify({gifs:Object.entries(frames).filter(([,entries])=>entries.length>1).map(([flow,entries])=>({output:path(`${flow}-host-workflow.gif`),maxWidth:1120,frames:entries}))},null,2));
 await browser.close();
}




