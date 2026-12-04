/**
 * Entry point for the Battle Factory web worker (bundled by the client's build). See worker.ts.
 */

import { createFactoryHost, type FactoryRequest } from './worker';

const scope = globalThis as any;
const host = createFactoryHost(response => scope.postMessage(response));
scope.onmessage = (event: { data: FactoryRequest }) => host.receive(event.data);
