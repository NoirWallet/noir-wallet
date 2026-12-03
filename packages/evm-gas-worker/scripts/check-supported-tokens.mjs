import { checkSupportedTokens } from '../src/check-supported-tokens.ts'

const apiKey = process.env.PIMLICO_API_KEY?.trim() ?? ''
if (!apiKey) {
  console.error('PIMLICO_API_KEY is required')
  process.exit(1)
}

const report = await checkSupportedTokens(apiKey)
for (const line of report.lines) console.log(line)
process.exit(report.ok ? 0 : 1)
