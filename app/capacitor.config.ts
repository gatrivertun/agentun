import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.tunsagent.agentun',
  appName: 'agentun',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
    backgroundColor: '#0b2d22',
  },
};

export default config;
