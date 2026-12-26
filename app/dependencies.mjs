import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {homedir} from 'node:os';
import path from 'node:path';

export const support = path.join(homedir(), 'Library/Application Support/Letta Voice/Community');
const here = createRequire(import.meta.url);
const locations = [support, path.dirname(here.resolve('./dependencies.mjs'))];
const resolve = name => here.resolve(name,{paths: locations});
export const {LettaAgentClient} = await import(pathToFileURL(resolve('@letta-ai/letta-agent-sdk')));
export const {Letta} = here(resolve('@letta-ai/letta-client'));
export const {WebSocketServer,WebSocket} = here(resolve('ws'));
