import assert from 'node:assert/strict';
import {chromium} from '../bank-lab/frontend/node_modules/playwright/index.mjs';

const origin='http://localhost:8090';
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto(origin);
  await page.getByRole('button',{name:'Sign in to browse',exact:true}).click();
  await page.locator('#username').fill('user2');
  await page.locator('#password').fill(process.env.LAB_DEMO_PASSWORD);
  await page.locator('#kc-login').click();
  const search=page.getByRole('button',{name:'Search',exact:true});
  await search.waitFor();
  assert.equal(await page.getByRole('button',{name:'Operator',exact:true}).count(),0);
  assert.equal(await page.getByText('Failure scenarios',{exact:true}).count(),0);
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:900});
    await page.waitForFunction(
      width => innerWidth === width && document.documentElement.scrollWidth <= width,
      width, {timeout:3000},
    );
  }
  await search.click();
  const stay=page.getByRole('button',{name:/^View stay:/}).first();
  await stay.waitFor();
  await stay.click();
  await page.getByRole('heading',{name:'Review your stay',exact:true}).waitFor();
  assert.equal(await page.getByText('Total for your stay',{exact:true}).count(),1);
  await page.getByRole('button',{name:'Reserve stay',exact:true}).click();
  await page.getByRole('heading',{name:'My trips',exact:true}).waitFor();
  const bank=page.getByRole('link',{name:/Continue to Bank/}).first();
  await bank.waitFor({timeout:30000});
  assert.equal(new URL(await bank.getAttribute('href')).origin,'http://localhost:8081');
  await bank.click();
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.locator('#username').fill('user2');
  await page.locator('#password').fill(process.env.BANK_TEST_DEMO_PASSWORD);
  await page.locator('#kc-login').click();
  await page.getByRole('combobox',{name:'From account'}).selectOption('299999999772');
  await page.getByLabel('Demo approval PIN').fill('2222');
  await page.getByRole('button',{name:/^Approve /}).click();
  await page.getByText('Payment complete',{exact:true}).waitFor({timeout:35000});
  await page.getByRole('link',{name:'Return to BookingApp',exact:true}).click();
  await page.getByRole('heading',{name:'My trips',exact:true}).waitFor();
  await page.getByText('Confirmed',{exact:true}).first().waitFor({timeout:35000});
  console.log('PASS: responsive booking UI, review price, real Bank handoff, payment approval and confirmed trip.');
} finally {
  await browser.close();
}
