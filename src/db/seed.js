'use strict';

const { query } = require('./pool');
const { hashPassword } = require('../utils/crypto');

/**
 * Seeds only the essential initial access accounts (Administrator and Accountant)
 * on an empty database, without inserting fictitious companies, rules, or invoices.
 */
async function seedIfEmpty() {
  const existing = await query('SELECT COUNT(*)::int AS total FROM users');
  if (existing.rows[0].total > 0) {
    return;
  }

  console.log('[SEED] Criando contas iniciais (Administrador e Contador)...');

  const adminRes = await query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'admin') RETURNING id`,
    ['Administrador FiscoTotal', 'admin@fiscototal.com.br', hashPassword('Admin@123')]
  );

  await query(
    `INSERT INTO users (name, email, password_hash, role, created_by)
     VALUES ($1, $2, $3, 'accountant', $4)`,
    ['Contador Principal', 'contador@fiscototal.com.br', hashPassword('Contador@123'), adminRes.rows[0].id]
  );

  console.log('[SEED] Contas iniciais criadas (banco limpo, pronto para cadastro real e upload de XML).');
}

module.exports = {
  seedIfEmpty,
};
