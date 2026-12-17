export const version = '2.56.1', tag = 'v' + version + '-1';
export const release = 'https://github.com/desktop/dugite-native/releases/download/' + tag;
export const gitReleases: Record<string, [string, string]> = {
  'darwin-arm64': ['macOS-arm64', '50d3cc0c2370304a137f52083912607b458fd05b2e1fed323379a8d264b5582a'],
  'darwin-x64': ['macOS-x64', '4522e2bdcc52c8f205f5fe561d337a24fa0a16d190ac47eb85fcc09a5fdb9da4'],
  'linux-arm64': ['ubuntu-arm64', '6b6ee4dd181bc513d4a5b63be9ddfd11c629c870a6bcd4fa5485ab9348f6e8be'],
  'linux-x64': ['ubuntu-x64', 'ec5d29407d0cf0a0cbd00bbd89b79a91a8213c03581893fcc5e3709387c9ca19'],
  'win32-x64': ['windows-x64', '1f5d4b9bea63233fdf76edd66b5b9555da12e5ca6769fc5bed2937a7d9bd4725'],
};
