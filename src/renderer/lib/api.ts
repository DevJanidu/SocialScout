import type { AgentOSBridge } from '@shared/ipc';

declare global {
  interface Window {
    agentOS?: AgentOSBridge;
  }
}

export function getApi(): AgentOSBridge {
  if (!window.agentOS) {
    throw new Error(
      'Electron IPC bridge (window.agentOS) is unavailable. Launch inside the SocialScout desktop app.'
    );
  }
  return window.agentOS;
}
