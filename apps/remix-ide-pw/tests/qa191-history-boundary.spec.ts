import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, blockCompilerSources, ensureFilePanel } from './helpers'
const gateway='https://qa191-history.invalid/v1'
const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*'}
for(const stream of [false,true]) test(`QA191: ${stream?'streaming':'nonstreaming'} tool history is bounded in bubble, download and reload`,async({page},info)=>{
 test.setTimeout(90000)
 let calls=0;const requests:any[]=[]
 const text=Array.from({length:300},(_,i)=>`qa191-line-${i+1}: ordinary synthetic content`).join('\n')
 await blockCompilerSources(page)
 await page.route(gateway+'/**',route=>{
  if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers})
  const body=route.request().postDataJSON();requests.push(body);calls++
  const tool={id:'qa191-read',index:0,type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'notes.md'})}}
  const message=calls===1?{role:'assistant',tool_calls:[tool]}:{role:'assistant',content:'QA191-DONE'}
  const usage={prompt_tokens:20,completion_tokens:10,total_tokens:30}
  const chunks=[{choices:[{index:0,delta:message,finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:calls===1?'tool_calls':'stop'}]},{choices:[],usage}]
  return route.fulfill({status:200,headers,contentType:stream?'text/event-stream':'application/json',body:stream?chunks.map(x=>`data: ${JSON.stringify(x)}\n\n`).join('')+'data: [DONE]\n\n':JSON.stringify({id:'qa191',choices:[{index:0,message,finish_reason:calls===1?'tool_calls':'stop'}],usage})})
 })
 await gotoHome(page);await ensureFilePanel(page)
 await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({name:'notes.md',mimeType:'text/plain',buffer:Buffer.from(text)})
 await page.locator('[data-id="aiModelVendorSelect"]').click()
 await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:/^OpenAI$/}).click()
 await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
 await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-qa191-not-a-key')
 await page.locator('[data-id="aiContextSelect"] .ant-select').click()
 await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:/^None/}).click()
 await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
 await page.locator('[data-id="aiStreamingToggle"]').setChecked(stream)
 await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
 await page.locator('.textarea-wrapper textarea').fill('Read notes.md, then say done.')
 await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
 await page.locator('[data-id="aiSendButton"]').click()
 await expect(page.locator('.chat-content-wrapper')).toContainText('QA191-DONE')
 await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
 expect(calls).toBe(2)
 const tool=requests[1].messages.find((x:any)=>x.role==='tool')
 expect(tool.content).toContain('qa191-line-300')
 const bubble=await page.locator('.chat-content-wrapper').innerText()
 expect.soft(bubble).not.toContain('qa191-line-300')
 await page.getByTestId('chat-history-oper-trigger').click()
 const downloading=page.waitForEvent('download')
 await page.getByRole('menuitem').filter({hasText:/Download chat history/}).click()
 const download=await downloading;const history=await readFile((await download.path())!,'utf8')
 expect.soft(history).not.toContain('qa191-line-300')
 const toolLine=history.split('\n').find(line=>line.startsWith('> read_file'))
 expect.soft(toolLine).toBeTruthy()
 if(toolLine)expect.soft(toolLine.split(' — ')[1]?.length).toBeLessThanOrEqual(160)
 await info.attach('history-boundary',{body:JSON.stringify({calls,bubble,history,fullToolResult:tool.content}),contentType:'application/json'})
 await page.reload();const settings=page.locator('.ai-topset-wrapper .ant-collapse-header');await expect(settings).toBeVisible();if(await settings.getAttribute('aria-expanded')==='true')await settings.click();await page.getByRole('button',{name:'Show earlier conversations',exact:true}).click();await expect(page.locator('.chat-content-wrapper')).toContainText('QA191-DONE')
 await info.attach('reload-boundary',{body:JSON.stringify({containsLastLine:(await page.locator('.chat-content-wrapper').innerText()).includes('qa191-line-300')}),contentType:'application/json'})
 expect.soft(await page.locator('.chat-content-wrapper').innerText()).not.toContain('qa191-line-300')
})
