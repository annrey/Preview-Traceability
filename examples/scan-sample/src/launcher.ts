import { probeConfig } from './shared/config';

export function startInstance(health: unknown) {
  return { health, config: probeConfig() };
}
