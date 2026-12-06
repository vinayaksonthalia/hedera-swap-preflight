// Public Testnet references for the completed supervised demo. Mirror Node
// supplies the message bytes and transaction records at verification time.
const holdEvidenceDigest = 'dfb9ff66194f3f6b0dae98f46992ade4cc1e975d3d1c74e6d6b2fdc079b29950';

export const RECORDED_SUPERVISED_RUN = {
  topicId: '0.0.11752691',
  intentId: 'intent-workbench-v1-hbar-sauce-01',
  purchaseCreatedAtMs: 1796547937216,
  hold: {
    phase: 'HOLD',
    state: 'CONFIRMED',
    tx_id: '0.0.11745810@1796548095.443301132',
    sequence_number: 3,
    consensus_timestamp: '1796548103.387177104',
    payload_sha256: '4c6f7e57d9699ecc08eed07c8de480376bc73ff423c43691d1a22dcbc41601cd',
    evidence_digest: holdEvidenceDigest,
  },
  swap: {
    state: 'CONFIRMED',
    tx_hash: '0x57221481d223b1283de5f366788af9c28820ffdc965df97e30c320ab2b0a0567',
    recipient: '0.0.11745810',
    credited_sauce_units: '5501521',
    swap_consensus_timestamp: '1796548415.938347264',
  },
  settled: {
    phase: 'SETTLED',
    state: 'CONFIRMED',
    tx_id: '0.0.11745810@1796548416.571878795',
    sequence_number: 4,
    consensus_timestamp: '1796548421.169068897',
    payload_sha256: '1427152b81f79ed2de53fc8edde9aa1d1cc721e8a5eec390361ffc4635725640',
    evidence_digest: holdEvidenceDigest,
  },
  approval: {
    min_out_units: '5446505',
    state_version: 3,
    evidence_digest: '0c9d050ef5fbdd18f45a0d79f6890a0026bdf6eaeaa2698753d7642dcdc7817f',
  },
} as const;
