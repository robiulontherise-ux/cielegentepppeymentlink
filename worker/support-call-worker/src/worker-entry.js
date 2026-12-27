// Cloudflare entry point: the fetch handler + the single SupportCallHubObject.

import worker from './index.js';

export { SupportCallHubObject } from './support-call-hub-object.js';
export default worker;
