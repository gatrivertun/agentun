import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.tunsagent.agentun',
  appName: 'agentun',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
    backgroundColor: '#f6f0e6',
  },
};

export default config;
