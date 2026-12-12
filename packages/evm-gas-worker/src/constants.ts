/** EntryPoint v0.8, Simple7702Account, and the ERC-20 paymaster. Same address on every chain. */
export const ENTRY_POINT = '0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108'
export const DELEGATE = '0xe6Cae83BdE06E4c305530e199D7217f42808555B'
export const PAYMASTER = '0x888888888888Ec68A58AB8094Cc1AD20Ba3D2402'
/** Unpacked factory sentinel. The bundler packs it into the EntryPoint v0.8 initCode prefix. */
export const EIP7702_INIT_CODE_FACTORY = '0x7702'

export const PIMLICO_RPC_ORIGIN = 'https://api.pimlico.io'
export const MAX_GAS_RPC_BYTES = 32 * 1024
export const MAX_UPSTREAM_BYTES = 64 * 1024
