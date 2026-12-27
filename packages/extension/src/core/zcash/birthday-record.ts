export type BirthdayProof = { address: string; timestamp: number; signature: string }
export type BirthdayRecord = BirthdayProof & { ciphertext: string }
