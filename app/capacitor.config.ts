import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.tunsagent.agentun',
  appName: 'Agentun',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
    backgroundColor: '#0b2d22',
  },
  plugins: {
    LocalNotifications: { smallIcon: 'ic_stat_agentun', iconColor: '#144a39' },
  },
};

export default config;
