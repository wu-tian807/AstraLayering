import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {generateVideo, type VideoJob} from '../turn.ts';
import {parseWorkflowEnvironment} from '../../shared/harness/environment.ts';
import {videoProviders} from '../../shared/video.ts';
for(const provider of videoProviders)test(`${provider} submits first frame, polls and downloads using its own protocol`,async t=>{
 const requests:{url:string;init?:RequestInit}[]=[];let downloads=0;
 const baseUrl='https://video.test/api',api={provider,baseUrl,apiKey:'secret-fixture',model:provider==='minimax'?'MiniMax-H3':'team/seedance-2.5-custom'};
 t.mock.method(globalThis,'fetch',async (url:string,init?:RequestInit)=>{
  requests.push({url,init});
  if(init?.method==='POST')return Response.json(provider==='minimax'?{task_id:'task-1'}:{id:'task-1',status:'queued'});
  if(url.endsWith('/task-1')) {
   if(provider==='minimax')return Response.json({task:{id:'task-1',status:'succeeded',content:{url:'https://cdn.test/result.mp4'}}});
   return Response.json(provider==='volcengine'?{status:'succeeded',content:{video_url:'https://cdn.test/result.mp4'}}:{status:'completed'});
  }
  if(++downloads===1)return new Response('',{status:503});
  return new Response('mp4',{headers:{'content-length':'3'}});
 });
 const result=await generateVideo(api,'turn',Buffer.from('png'),{poll:1});
 assert.equal(result.bytes.toString(),'mp4');assert.equal(downloads,2);
 const body=JSON.parse(requests[0].init!.body as string);
 assert.equal(body.model,api.model);
 if (provider === 'minimax' || provider === 'volcengine') assert.equal(body.ratio, 'adaptive');
 else assert.equal(Object.hasOwn(body,'ratio'),false);
 if (provider !== 'openai') assert.equal(body.generate_audio,false);
 else assert.equal(Object.hasOwn(body, 'generate_audio'),false);
 assert.equal(Object.hasOwn(body,'aspect_ratio'),false);
 if(provider==='volcengine') {
  assert.equal(requests[0].url,baseUrl+'/contents/generations/tasks');
  assert.equal(body.content[1].role,'first_frame');assert.match(body.content[1].image_url.url,/^data:image\/png;base64,/);
  assert.equal(body.duration,5);assert.equal(body.generate_audio,false);
  assert.equal(requests.at(-1)!.init?.headers,undefined);
 }else if(provider==='openrouter') {
  assert.equal(body.duration,5);assert.equal(body.seconds,undefined);assert.equal(body.frame_images[0].frame_type,'first_frame');
  assert.equal(body.resolution,'720p');
  assert.equal(requests.at(-1)!.url,baseUrl+'/videos/task-1/content?index=0');
 }else if(provider==='minimax') {
  assert.equal(result.id,'task-1');assert.equal(result.status.status,'succeeded');
  assert.equal(requests[0].url,baseUrl+'/v2/video_generation');
  assert.equal(requests[1].url,baseUrl+'/v2/query/video_generation/task-1');
  assert.equal(requests.at(-1)!.url,'https://cdn.test/result.mp4');
  assert.equal(requests.at(-1)!.init?.headers,undefined);
  assert.equal(body.duration,5);assert.equal(body.resolution,'768P');assert.equal(body.generate_audio,false);
  assert.equal(body.content[1].role,'first_frame');assert.match(body.content[1].image_url.url,/^data:image\/png;base64,/);
 }else {
  assert.equal(body.seconds,'5');assert.match(body.input_reference,/^data:image\/png;base64,/);
  assert.equal(requests.at(-1)!.url,baseUrl+'/videos/task-1/content');
 }
});

const proxy = { provider: 'minimax' as const, baseUrl: 'https://proxy.test/hailuo', model: 'MiniMax-H3', apiKey: 'fixture' };
const audioRejection = { error: { http_code: '400', message: 'unsupported field generate_audio', type: 'bad_request_error' } };

test('a MiniMax proxy can reject audio without losing the adaptive frame or resubmitting on resume', async t => {
  const posts: Record<string, unknown>[] = [];
  let saved: VideoJob | undefined, resuming = false;
  const checkpoint = { read: async () => saved, write: async (job: VideoJob) => { saved = job; } };
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return posts.length === 1 ? Response.json(audioRejection, { status: 400 }) : Response.json({ task_id: 'paid' });
    }
    if (url.endsWith('/paid')) {
      if (!resuming) return new Response('', { status: 401 });
      return Response.json({ task: { status: 'succeeded', content: { url: 'https://cdn.test/clip' } } });
    }
    return new Response('mp4');
  });
  const run = () => generateVideo(proxy, 'turn', Buffer.from('image'), { poll: 1, checkpoint });
  await assert.rejects(run(), /401/);
  assert.equal(saved?.id, 'paid');
  resuming = true;
  assert.equal((await run()).id, 'paid');
  assert.equal(posts.length, 2);
  const { generate_audio, ...withoutAudio } = posts[0];
  assert.equal(generate_audio, false);
  assert.equal(withoutAudio.ratio, 'adaptive');
  assert.deepEqual(posts[1], withoutAudio);
});

test('separate explicit rejections only remove the named optional fields once', async t => {
  const posts: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body)));
    if (posts.length === 1) return Response.json({ error: { code: 'unsupported_parameter', param: 'ratio' } }, { status: 422 });
    return new Response("Unknown parameter: 'generate_audio'", { status: 400 });
  });
  await assert.rejects(generateVideo(proxy, 'turn', Buffer.from('image')), /400/);
  assert.equal(posts.length, 3);
  const { ratio, ...withoutRatio } = posts[0];
  assert.equal(ratio, 'adaptive');
  assert.deepEqual(posts[1], withoutRatio);
  const { generate_audio, ...required } = withoutRatio;
  assert.equal(generate_audio, false);
  assert.deepEqual(posts[2], required);
});

test('unrelated validation, ambiguous responses and server errors never cause parameter removal', async t => {
  const cases = [
    [400, { message: 'unsupported FL2VA ratio' }],
    [400, { message: 'The selected aspect ratio is not supported' }],
    [400, { message: 'unsupported field resolution' }],
    [400, { message: 'unsupported field generate_audio_format' }],
    [400, { message: 'invalid value for generate_audio' }],
    [400, { task_id: 'existing', ...audioRejection }],
    [403, audioRejection], [429, audioRejection], [500, audioRejection],
  ] as const;
  let index = 0;
  const calls = t.mock.method(globalThis, 'fetch', async () => {
    const [status, detail] = cases[index];
    return Response.json(detail, { status });
  });
  for (; index < cases.length; index++) {
    await assert.rejects(generateVideo(proxy, 'turn', Buffer.from('image')));
    assert.equal(calls.mock.callCount(), index + 1);
  }
});

for (const [model, resolution] of [['minimax/hailuo-3', '2K'], ['minimax/hailuo-3-max', '768p']]) {
 test(`OpenRouter ${model} submits at ${resolution}`, async t => {
  const videoApi = parseWorkflowEnvironment(`video_provider=openrouter\nvideo_base_url=https://video.test/api/v1\nvideo_api_key=fixture\nnine_axis_view_video_model=${model}`).videoApi!;
  const calls = t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
   if (init?.method === 'POST') {
    const body = JSON.parse(init.body as string);
    assert.equal(body.model, model);
    assert.equal(body.resolution, resolution);
    assert.equal(body.frame_images[0].frame_type, 'first_frame');
    assert.equal(body.frame_images[0].image_url.url, 'data:image/png;base64,' + Buffer.from('png').toString('base64'));
    return Response.json({ id: 'task-1', status: 'completed' });
   }
   return new Response('mp4');
  });
  assert.equal((await generateVideo(videoApi, 'turn', Buffer.from('png'))).bytes.toString(), 'mp4');
  assert.equal(calls.mock.callCount(), 2);
 });
}

for (const [provider, fixed] of [['volcengine', true], ['openrouter', true], ['volcengine', false], ['minimax', false]] as const) {
 test(`${provider} resumes a legacy job with ${fixed ? 'fixed' : 'omitted'} aspect ratio`, async t => {
  const baseUrl = 'https://video.test/api', model = 'fixture-model', prompt = 'turn', image = Buffer.from('png');
  const url = `data:image/png;base64,${image.toString('base64')}`;
  const body = provider !== 'openrouter'
   ? { model, content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url }, role: 'first_frame' }],
     duration: 5, resolution: provider === 'minimax' ? '768P' : '720p', ...(fixed ? { ratio: '1:1' } : {}), generate_audio: false }
   : { model, prompt, duration: 5, resolution: '720p', aspect_ratio: '1:1', generate_audio: false,
     frame_images: [{ type: 'image_url', image_url: { url }, frame_type: 'first_frame' }] };
  const requestHash = createHash('sha256').update(JSON.stringify({ provider, baseUrl, body })).digest('hex');
  const checkpoint = {
   read: async () => ({ version: 1 as const, id: 'existing-video', requestHash }),
   write: async () => assert.fail('An existing video job must not be replaced'),
  };
  const calls = t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
   assert.notEqual(init?.method, 'POST');
   if (url.endsWith('/existing-video') && provider === 'minimax') {
    return Response.json({ task: { status: 'succeeded', content: { url: 'https://cdn.test/video.mp4' } } });
   }
   if (url.endsWith('/existing-video')) return Response.json(provider === 'volcengine'
    ? { status: 'succeeded', content: { video_url: 'https://cdn.test/video.mp4' } } : { status: 'completed' });
   return new Response('mp4');
  });
  const api = { provider, baseUrl, model, apiKey: 'fixture-key' };
  const result = await generateVideo(api, prompt, image, { checkpoint });
  assert.equal(result.id, 'existing-video');
  assert.equal(result.bytes.toString(), 'mp4');
  assert.equal(calls.mock.callCount(), 2);
 });
}

test('OpenRouter H3 resumes an existing 720p job without submitting another one', async t => {
 const baseUrl = 'https://video.test/api/v1', model = 'minimax/hailuo-3', prompt = 'turn', image = Buffer.from('png');
 const body = { model, prompt, duration: 5, resolution: '720p', generate_audio: false,
  frame_images: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${image.toString('base64')}` }, frame_type: 'first_frame' }] };
 const provider = 'openrouter';
 const requestHash = createHash('sha256').update(JSON.stringify({ provider, baseUrl, body })).digest('hex');
 const checkpoint = {
  read: async () => ({ version: 1 as const, id: 'existing-video', requestHash }),
  write: async () => assert.fail('An existing video job must not be replaced'),
 };
 const calls = t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
  assert.equal(init?.method, 'GET');
  if (url.endsWith('/existing-video')) return Response.json({ status: 'completed' });
  return new Response('mp4');
 });
 const result = await generateVideo({ provider, baseUrl, model, apiKey: 'fixture-key' }, prompt, image, { checkpoint });
 assert.equal(result.id, 'existing-video');
 assert.equal(result.bytes.toString(), 'mp4');
 assert.equal(calls.mock.callCount(), 2);
});

test('video defaults are native, arbitrary model IDs work and invalid providers fail before a request',()=>{
 const config=parseWorkflowEnvironment('video_base_url=https://video.test/api\nvideo_api_key=fixture');
 assert.equal(config.videoApi?.provider,'minimax');assert.equal(config.videoApi?.model,'MiniMax-H3');
 assert.equal(parseWorkflowEnvironment('video_provider=openai\nnine_axis_view_video_model=my-seedance-2').env.video_provider,'openai');
 assert.equal(parseWorkflowEnvironment('video_provider=minimax\nvideo_base_url=https://api.minimax.cn\nvideo_api_key=fixture\nnine_axis_view_video_model=MiniMax-H3').videoApi?.provider,'minimax');
 assert.throws(()=>parseWorkflowEnvironment('video_provider=unsupported'),Error);
 assert.throws(()=>parseWorkflowEnvironment('nine_axis_view_video_model=*'),Error);
});
