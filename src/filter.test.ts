import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasTechnicalEvidence, extractMatchedSignals } from './filter.js';

describe('SignalLedger — Filtro Determinístico', () => {
  it('rejeita texto sem evidência técnica (evita falso positivo)', () => {
    const noise =
      'Gostaria que vocês adicionassem um botão bonito na tela inicial para o meu projeto no-code ficar mais moderno e fácil de usar.';
    assert.equal(hasTechnicalEvidence(noise), false);
    assert.deepEqual(extractMatchedSignals(noise), []);
  });

  it('rejeita mensagem de boas-vindas de bot mesmo contendo termos técnicos', () => {
    const botGreeting = `Hello! Thank you for your contribution.

      Please make sure your Solana Anchor PR includes tests for seeds = [b"vault"] and signer checks before review.
      \`\`\`rust
      pub fn initialize(ctx: Context<Initialize>) -> Result<()> { Ok(()) }
      \`\`\`
    `;
    assert.equal(hasTechnicalEvidence(botGreeting), false);
  });

  it('rejeita proposta conceitual ou RFC sem falha ou bug concreto', () => {
    const proposal = `[PROPOSAL] RFP-021 - Trustless Consensus State Attestation Bridge

      This proposal outlines an architecture for a zk verifier and signer coordination layer with AccountInfo abstractions.
      \`\`\`rust
      struct BridgeState { bump: u8 }
      \`\`\`
    `;
    const rfc = `PQAI: leanSPHINCS on every chain (RFC 0001)

      Discussion on signer and AccountInfo design across chains without a concrete failure or exploit.
    `;
    assert.equal(hasTechnicalEvidence(proposal), false);
    assert.equal(hasTechnicalEvidence(rfc), false);
  });

  it('rejeita bloco de código genérico fora do domínio', () => {
    const offDomain = `
      A smart TV não encontrou o canal após atualizar o aplicativo na sala de estar.
      Error: device unreachable during discovery on local network
      \`\`\`json
      { "tv": "tcl", "status": "offline" }
      \`\`\`
    `;
    assert.equal(hasTechnicalEvidence(offDomain), false);
  });

  it('rejeita null ou string curta', () => {
    assert.equal(hasTechnicalEvidence(null), false);
    assert.equal(hasTechnicalEvidence('Erro no PDA'), false);
  });

  it('aprova issue real com ConstraintSeeds e PDA', () => {
    const realIssue = `
      Ao chamar a instrução de saque no programa Anchor, ocorre falha de validação de PDA.
      O erro retornado é AnchorError: ConstraintSeeds was violated.
      Verifiquei que seeds = [b"vault", authority.key().as_ref()] e bump não estão batendo com a conta derivada no cliente.
    `;
    assert.equal(hasTechnicalEvidence(realIssue), true);
    // matched_signals agora guarda nomes estáveis, não fonte de regex.
    assert.deepEqual(extractMatchedSignals(realIssue), [
      'constraint_error',
      'seeds_or_bump',
    ]);
  });

  it('aprova issue com bloco de código e panic em Solana/PDA', () => {
    const panicIssue = `
      O programa Solana entrou em pânico durante execução local após alteração na PDA.
      thread 'main' panicked at 'index out of bounds: the len is 1 but the index is 2'
      \`\`\`rust
      let bump = ctx.bumps.vault;
      \`\`\`
    `;
    assert.equal(hasTechnicalEvidence(panicIssue), true);
  });
});
