import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicWriteFile, mkdir, readFile } from '../storage/fs-helpers.js';
import { getRuntimeDir } from '../utils/paths.js';

export const bindingSchema = z.object({
  viewerId: z.string().uuid(),
  client: z.string().min(1),
  taskId: z.string().min(1),
  attemptId: z.string().min(1),
  origin: z.string().url(),
  workspaceId: z.string().min(1),
  sessionId: z.string().regex(/^session:[a-f0-9-]{36}$/),
  windowId: z.string().regex(/^window:[a-f0-9-]{36}$/),
  blockId: z.string().regex(/^block:[a-f0-9-]{36}$/),
  hostId: z.string().uuid(),
  instanceId: z.string().min(1),
});
export type Binding = z.infer<typeof bindingSchema>;

export class ViewerRecords {
  constructor(private readonly root = join(getRuntimeDir(), 'rex-viewers')) {}
  private file(task: string) {
    return join(this.root, createHash('sha256').update(task).digest('hex') + '.json');
  }
  async save(value: Binding) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await atomicWriteFile(this.file(value.taskId), JSON.stringify(bindingSchema.parse(value)));
  }
  async load(task: string) {
    return bindingSchema.parse(JSON.parse(await readFile(this.file(task), 'utf8')));
  }
}

// Rex supplies OSC7577_TOKEN only to the pane. It is never a VK credential.
// Use the fixed viewer program as resume argv, without a shell or task command.
// On restore the user follows the link and explicitly reauthorizes the viewer.
export const monitorProgram = String.raw`
const [address,url,mode]=process.argv.slice(1);
const token=process.env.OSC7577_TOKEN;
const args=[process.execPath,'--no-addons','--no-global-search-paths','-e',process.execArgv.at(-1),address,url,'restore'];
if(/^[A-Za-z0-9_-]{22,64}$/.test(token||'')){
 const argv=args.map(v=>Buffer.from(v).toString('base64')).join(',');
 const body='pid='+process.pid+':time='+Math.floor(Date.now()/1000)+':argv='+argv;
 const mac=require('node:crypto').createHash('sha256').update(body+':'+token).digest('hex');
 process.stdout.write('\x1b]7577;'+body+':mac='+mac+'\x1b\\');
}
delete process.env.OSC7577_TOKEN;
const restore=mode==='restore';
if(restore)console.log('Confirm this viewer in VERITAS: '+url);
const until=Date.now()+(restore?120000:3000);
function connect(){
 try{
 const folder=require('node:fs').lstatSync(require('node:path').dirname(address));
 if(!folder.isDirectory()||folder.uid!==process.getuid()||(folder.mode&63)!==0)throw new Error();
 }catch{
 if(Date.now()<until)setTimeout(connect,500);else console.log('Viewer unavailable.');
 return;
 }
 const socket=require('node:net').connect(address);
 let connected=false;
 socket.once('connect',()=>{connected=true;socket.pipe(process.stdout,{end:false})});
 socket.on('error',()=>{
 if(!connected && Date.now()<until)setTimeout(connect,500);
 else console.log('Viewer unavailable. Return to VERITAS.');
 });
}
connect();
`
  .trim()
  .replace(/\s*\n\s*/g, ' ');
