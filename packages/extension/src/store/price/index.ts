import type { AssetPriceSnapshot } from '@/core/prices/asset-price-channel'

export class AssetPriceSnapshotStore {
  private snapshot: AssetPriceSnapshot | null = null
  private readonly listeners = new Set<() => void>()

  getSnapshot = () => this.snapshot

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  hasSubscribers(): boolean {
    return this.listeners.size > 0
  }

  publish(snapshot: AssetPriceSnapshot): void {
    if (snapshot.prices === null && this.snapshot?.network === snapshot.network) return
    this.snapshot = snapshot
    this.listeners.forEach(listener => listener())
  }
}
