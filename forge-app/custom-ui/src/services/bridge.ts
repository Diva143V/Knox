import { DemoBridgeAdapter } from './demoBridge';
import { ForgeBridgeAdapter } from './forgeBridge';
import type { KnoxUiPort } from './port';

export type {
  IngestPreviewPayload,
  KnoxUiPort,
  ProjectGraphPayload,
  WebhookInfoPayload,
} from './port';
export { DemoBridgeAdapter } from './demoBridge';
export { ForgeBridgeAdapter } from './forgeBridge';

export function createKnoxBridge(): KnoxUiPort {
  const isForge = typeof window !== 'undefined' && window.location.protocol !== 'http:';
  return isForge ? new ForgeBridgeAdapter() : new DemoBridgeAdapter();
}
