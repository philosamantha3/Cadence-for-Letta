import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {homedir} from 'node:os';
import {existsSync} from 'node:fs';
import path from 'node:path';

// Keep this in sync with Setup.swift and install-runtime.sh for in-place upgrades.
const current = path.join(homedir(), 'Library/Application Support/Cadence for Letta/Community');
const legacy = path.join(homedir(), 'Library/Application Support/Letta Voice/Community');
export const support = !existsSync(current) && existsSync(legacy) ? legacy : current;
const here = createRequire(import.meta.url);
const locations = [support, path.dirname(here.resolve('./dependencies.mjs'))];
const resolve = name => here.resolve(name,{paths: locations});
export const {LettaAgentClient} = await import(pathToFileURL(resolve('@letta-ai/letta-agent-sdk')));
export const {Letta} = here(resolve('@letta-ai/letta-client'));
export const {WebSocketServer,WebSocket} = here(resolve('ws'));
