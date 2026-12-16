// Task PEA methods on the multichain provider. Only workbench origins may call them; see
// isWorkbenchOrigin in the first-party policy.
export const WORKBENCH_RUNTIME_METHODS = Object.freeze([
  'noir_connect',
  'noir_getConnection',
  'noir_provisionPeaBatch',
  'noir_authorizeWorkflowTask',
  'noir_signTaskTransactions',
  'noir_sweepAndRetirePeaBatch',
  'noir_proveTaskLanes',
  'noir_fundTaskFromShield',
  'noir_fundTaskFromZcash',
  'noir_withdrawFromTask',
  'noir_swapOnTask',
  'noir_returnTaskToShield',
  'noir_continueTask',
  'noir_getTaskFunding',
  'noir_checkShieldFunding',
  'noir_openShieldDeposit',
  'noir_listTasks',
  'noir_recoverTasks',
  'noir_exportTaskKeys',
  'noir_requestUnlock'
] as const)

export type WorkbenchRuntimeMethod = (typeof WORKBENCH_RUNTIME_METHODS)[number]

export function isWorkbenchRuntimeMethod(value: unknown): value is WorkbenchRuntimeMethod {
  return (
    typeof value === 'string' && (WORKBENCH_RUNTIME_METHODS as readonly string[]).includes(value)
  )
}
