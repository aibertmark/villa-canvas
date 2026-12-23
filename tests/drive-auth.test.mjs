import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

// A stand-in rclone: never reads the real configuration or contacts Google.
const root=await mkdtemp(join(tmpdir(),'rc-auth-'))
const file=name=>join(root,name)
await writeFile(file('rclone'),`#!/bin/sh
cd '${root}'
echo "$*" >> calls
case "$1 $2" in
  "listremotes --long") [ -f remote ] && echo 'fictional: drive'; exit 0;;
  "config create"|"config update")
    touch remote
    if [ -f hang ]; then rm hang; touch waiting; exec sleep 30; fi
    touch token; exit 0;;
esac
[ -f token ] && exit 0
echo '2026/01/01 00:00:00 CRITICAL: Failed to create file system: empty token found' >&2
exit 1
`,{mode:0o755})
process.env.RC_RCLONE=file('rclone')
process.env.RC_DRIVE_REMOTE='fictional'
const {drive,driveError}=await import('../src/render/drive.js')
test.after(()=>rm(root,{recursive:true,force:true}))
const connect=()=>drive(root,{action:'drive_connect',confirmCloud:true})
const calls=async()=>(await readFile(file('calls'),'utf8')).split('\n').filter(s=>s.startsWith('config '))

test('a remote left without a token reports the cause and can be authorized again',async()=>{
  await writeFile(file('remote'),'')
  await assert.rejects(drive(root,{action:'drive_status'}),/授权未完成或已失效.*empty token/)
  await assert.rejects(drive(root,{action:'drive_connect'}),/请确认/)
  assert.deepEqual(await calls(),[])
  assert.deepEqual(await connect(),{ready:true,remote:'fictional'})
  assert.match((await calls())[0],/^config update fictional /)
})

test('a missing remote is created',async()=>{
  for(const name of ['remote','token','calls'])await rm(file(name),{force:true})
  assert.equal((await connect()).ready,true)
  assert.match((await calls())[0],/^config create fictional drive scope=drive /)
})

test('a new attempt replaces an abandoned one',async()=>{
  await rm(file('token'))
  await writeFile(file('hang'),'')
  const first=assert.rejects(connect(),/新的授权请求/)
  while(!existsSync(file('waiting')))await new Promise(r=>setTimeout(r,10))
  assert.equal((await connect()).ready,true)
  await first
})

test('errors separate network, quota and sign-in causes and hide secrets',()=>{
  assert.match(driveError("ERROR : couldn't fetch token: dial tcp: i/o timeout").message,/^无法连接 Google/)
  assert.match(driveError("ERROR : couldn't fetch token: invalid_grant").message,/^Google Drive 授权/)
  assert.match(driveError('ERROR : googleapi: Error 403: storageQuotaExceeded').message,/^Google Drive 空间不足/)
  assert.match(driveError('ERROR : something new').message,/^Drive 访问失败（rclone：ERROR : something new）/)
  const text=driveError('ERROR : {"access_token":"abc123","refresh_token":"1//xyz"} ya29.secret http://127.0.0.1:53682/auth?state=qqq').message
  assert.doesNotMatch(text,/abc123|xyz|secret|qqq/)
})
