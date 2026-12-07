import {test,expect} from '@playwright/test'
import {blockCompilerSources,gotoHome,readSavedFile} from './helpers'
for(const kind of ['invalid-json','no-files','unresolved'])test('@gate QA213 authored Gist '+kind+' error follows live Chinese locale while filenames stay literal',async({page},info)=>{
 const id='de112233445566778899aabbccddeeff0';const root='gist-'+id+'/';await blockCompilerSources(page);await page.route('https://api.github.com/gists/'+id,r=>kind==='invalid-json'?r.fulfill({status:200,body:'not-json'}):r.fulfill({json:kind==='no-files'?{}:{files:{'Inline.sol':{content:'// inline control\n',truncated:false},'Settings.sol':{content:'',truncated:true,raw_url:'https://gist.githubusercontent.com/raw/'+id+'/Settings.sol'}}}}));await page.route('https://gist.githubusercontent.com/**',r=>r.fulfill({status:503,body:'syntheticrawunavailable'}));await gotoHome(page);await page.locator('[data-id=headerInterfaceLanguage]').selectOption('zh-CN');await page.goto('/#gist='+id);const modal=page.locator('.modal:visible');await expect(modal).toBeVisible();await info.attach('first-gist-copy',{body:await modal.innerText(),contentType:'text/plain'});await expect(modal).toContainText(kind==='invalid-json'?'Gist 响应不是 JSON':kind==='no-files'?'Gist 响应不包含文件':'无法加载以下 Gist 文件');if(kind==='unresolved'){await expect(modal).toContainText('Settings.sol');await expect.poll(()=>readSavedFile(page,root+'Inline.sol')).toBe('// inline control\n');expect(await readSavedFile(page,root+'Settings.sol')).toBe('')};await page.locator('[data-id=headerInterfaceLanguage]').selectOption('zh-TW');await expect(modal).toContainText(kind==='invalid-json'?'Gist 回應不是 JSON':kind==='no-files'?'Gist 回應不包含檔案':'無法載入以下 Gist 檔案');if(kind==='unresolved')await expect(modal).toContainText('Settings.sol')
})

test('@gate QA213 invalid Gist hash displays a localized hint without starting an import', async ({ page }) => {
  await blockCompilerSources(page)
  let gistRequests = 0
  page.on('request', request => { if (request.url().startsWith('https://api.github.com/gists/')) gistRequests++ })
  await gotoHome(page)
  await page.goto('/#gist=invalid-gist')
  const modal = page.locator('.modal:visible')
  await expect(modal).toContainText('Please provide a valid Gist ID or URL.')
  for (const [locale, expected] of [['zh-CN', '请提供有效的 Gist ID 或 URL。'], ['zh-TW', '請提供有效的 Gist ID 或 URL。']]) {
    await page.locator('[data-id=headerInterfaceLanguage]').selectOption(locale)
    await expect(modal).toContainText(expected)
  }
  expect(gistRequests).toBe(0)
})
