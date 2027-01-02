export function assertRoutableAssetId(assetId: string): void {
  if (!assetId || assetId.length > 512 || /[\u0000-\u001f\u007f]/.test(assetId)) {
    throw new Error('Invalid asset route')
  }
}
