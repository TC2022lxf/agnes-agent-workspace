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
 await page.goto(url(listing));

 const nav=id('home-entry-listing-workbench');
 if(await nav.count()===0){
   console.log('Sidebar entries', await page.locator('[data-testid^=home-entry-]').evaluateAll(rows=>rows.map(row=>[row.dataset.testid,row.textContent.trim()])));
   await id('workbench-right-toggle').first().click();
   await id('workbench-tab-ecom.listing-workbench').click();
 } else await nav.click();
 await expect(id('listing-workbench-root')).toBeVisible({timeout:25000});
 const dropdown=id('listing-draft-select');
 await expect(dropdown.locator('option[value="real-s1-peakstride"]')).toBeAttached({timeout:25000});
 await dropdown.selectOption('real-s1-peakstride');
 await expect(id('input-title')).toHaveValue(/PeakStride/,{timeout:25000});
 await page.screenshot({path:dir('frames/listing-workbench.png')});

} finally {await browser.close();}

