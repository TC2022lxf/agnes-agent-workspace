import { chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
const executablePath=[chromium.executablePath(),'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser=await chromium.launch({executablePath});
try {
 const page=await browser.newPage({viewport:{width:1440,height:960}});
 page.on('pageerror', e=>console.log('PAGE ERROR',e.message));
 page.on('console', m=>{if(['error','warning'].includes(m.type()))console.log(m.type(),m.text().replace(/https?:[^ ]+/g,'[url]'))});
 page.on('response', async r=>{const url=new URL(r.url()); if(url.pathname.includes('client-modules')) console.log('MODULE HTTP',r.status(),url.pathname)});
 page.on('websocket',ws=>ws.on('framereceived',({payload})=>{try { const msg=JSON.parse(payload); const rows=msg.result?.rows; if(Array.isArray(rows)&&rows.some(r=>JSON.stringify(r).includes('canvas-studio'))) console.log('CANVAS ROSTER',JSON.stringify(rows.filter(r=>JSON.stringify(r).includes('canvas-studio'))).slice(0,1800)) } catch {}}));
 const [id]=JSON.parse(await readFile(new URL('./session-ids.json',import.meta.url)));
 await page.goto('http://127.0.0.1:4190/?session='+encodeURIComponent(id));
 await page.locator('[data-testid="home-entries"]').waitFor({timeout:20000});
 await page.getByTestId('first-run-skip').click({timeout:8000}).catch(()=>{});
 await page.getByTestId('home-entry-canvas-studio').click({timeout:15000});
 await page.getByTestId('canvas-studio-page').waitFor({timeout:15000});
 await page.waitForTimeout(800);
 await page.getByTestId('canvas-welcome-import-assets').click();
 await page.waitForTimeout(700);
 console.log('CANVAS',await page.getByTestId('canvas-studio-page').innerText());
 console.log('NAV',await page.locator('[data-testid="home-entries"]').innerText());
 console.log('BUTTONS',await page.getByRole('button').evaluateAll(els=>els.filter(e=>e.getBoundingClientRect().width>0).map(e=>[e.dataset.testid,e.getAttribute('aria-label'),e.innerText]).slice(0,60)));
 await page.screenshot({path:'ecom/samples/canvas-live-verification-20261209/frames/host-probe.png'});
} finally {await browser.close()}




