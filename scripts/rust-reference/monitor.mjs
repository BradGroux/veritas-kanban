import { capturePiTurn } from './monitor-pi.mjs';
import { captureRexReconnect } from './monitor-rex.mjs';

export async function capture() {
  return [await capturePiTurn(), await captureRexReconnect()];
}
