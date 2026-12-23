export function gasStationSubmissionCopy(
  phase: 'funding' | 'submitting' | null,
  status: string | null
):
  | {
      readonly submissionTitle: string
      readonly submissionDescription: string
    }
  | undefined {
  if (phase !== 'funding') return undefined
  return {
    submissionTitle: 'Requesting gas',
    submissionDescription: status === 'SENT' ? 'Sent, waiting for confirmation' : 'Processing'
  }
}
