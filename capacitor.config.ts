const config = {
  appId: 'com.darwin.flasher',
  appName: 'Darwin Image Flasher',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {},
};

export default config;
