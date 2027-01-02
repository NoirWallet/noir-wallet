import type { NativeTransferRecoveryResult } from './native/native-transfer-controller'

export function bindTransfer<ApprovalArgs extends unknown[], Submission>(controller: {
  approve(...args: ApprovalArgs): Promise<Submission>
  resumeBroadcast(transactionId: string): Promise<Submission>
}) {
  return {
    approve: controller.approve.bind(controller),
    resume: controller.resumeBroadcast.bind(controller)
  }
}

export function bindNativeRecovery(controller: {
  recoverSignedTransfers(): Promise<NativeTransferRecoveryResult>
}) {
  return { recoverSignedTransfers: controller.recoverSignedTransfers.bind(controller) }
}
