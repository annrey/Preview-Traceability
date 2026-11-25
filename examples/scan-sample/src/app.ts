import { startInstance } from './launcher';
import { healthCheck } from './shared/health';

export function main() {
  return startInstance(healthCheck);
}
