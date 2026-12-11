import { chromium, expect } from '@playwright/test';
import { readFile,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const dir = (name) => fileURLToPath(new URL(name, import.meta.url));
const [images,listing] = JSON.parse(await readFile(dir('session-ids.json')));
const browser = await chromium.launch({executablePath:'C:/Users/xulin/AppData/Local/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-win64/chrome-headless-shell.exe'});
const page = await browser.newPage({viewport:{width:1440,height:960}});
const id = (name) => page.getByTestId(name);
const serviceCalls=[];
page.on('response',response=>{
 if (!/\/api\/client-modules\/(service|effect)$/.test(response.url())) return;
 const {service} = response.request().postDataJSON();
 serviceCalls.push({service,status:response.status()});
});
const url = (session) => `http://127.0.0.1:4177/?session=${session}`;
try {
 await page.goto(url(images));
 await id('home-entry-canvas-studio').click();
 await id('canvas-selector').selectOption('canvas-mxgf85f2',{timeout:25000});
 await expect(page.locator('[data-node-kind="image"]')).toHaveCount(2,{timeout:25000});
 await expect.poll(()=>page.locator('[data-node-kind=image] img').evaluateAll(imgs=>imgs.filter(i=>i.naturalWidth>0).length),{timeout:35000}).toBe(2);
 await page.screenshot({path:dir('frames/restored-sidebar.png')});
 await writeFile(dir('sidebar-recheck.json'),JSON.stringify({node:process.version,serviceCalls,canvas:true,spentRmb:0},null,2));
} catch(e) {
 await page.screenshot({path:dir('frames/combined-verification-failure.png')});
 throw e;
} finally {await browser.close();}

