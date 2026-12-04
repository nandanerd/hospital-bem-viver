const express = require("express");
const fs = require("fs");
const path = require("path");
const cors = require("cors");
const { Pool } = require("pg");

const app = express();

app.use(express.json());
app.use(cors());
app.use(express.static(path.join(__dirname, "../frontend")));

// ===============================
// BANCO DE DADOS (Postgres)
// ===============================

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const TABELAS = ["usuarios", "pacientes", "triagens", "consultas"];
let bancoPronto;

async function prepararBanco() {
  for (const tabela of TABELAS) {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${tabela} (id BIGSERIAL PRIMARY KEY, dados JSONB NOT NULL)`
    );
  }

  // Copia os usuários do db.json na primeira execução
  const { rowCount } = await pool.query("SELECT 1 FROM usuarios LIMIT 1");
  if (rowCount === 0) {
    const inicial = require("./db.json");
    for (const u of inicial.usuarios || []) {
      await inserir("usuarios", u);
    }
  }
}

async function inserir(tabela, dados) {
  const { rows } = await pool.query(
    `INSERT INTO ${tabela} (dados) VALUES ($1) RETURNING id, dados`,
    [JSON.stringify(dados)]
  );
  return { ...rows[0].dados, id: Number(rows[0].id) };
}

async function listar(tabela) {
  const { rows } = await pool.query(`SELECT id, dados FROM ${tabela} ORDER BY id`);
  return rows.map(r => ({ ...r.dados, id: Number(r.id) }));
}

// Prepara o banco e captura erros das rotas
function rota(funcao) {
  return async (req, res) => {
    try {
      if (!bancoPronto) {
        bancoPronto = prepararBanco().catch(erro => {
          bancoPronto = null;
          throw erro;
        });
      }
      await bancoPronto;
      await funcao(req, res);
    } catch (erro) {
      console.error(erro);
      res.status(500).json({ erro: "Erro no servidor. Veja os logs." });
    }
  };
}

// ===============================
// LOGIN
// ===============================

app.post("/login", rota(async (req, res) => {
  const usuario = String(req.body.usuario || "").trim();
  const senha = String(req.body.senha || "").trim();

  if (!usuario || !senha) {
    return res.status(400).json({ erro: "Preencha usuário e senha." });
  }

  const user = (await listar("usuarios")).find(u =>
    String(u.usuario).trim() === usuario &&
    String(u.senha).trim() === senha
  );

  if (!user) {
    return res.status(401).json({ erro: "Usuário ou senha inválidos." });
  }

  res.json({ sucesso: true, usuario: user.usuario, tipo: user.tipo });
}));

// ===============================
// ATENDIMENTO
// ===============================

app.post("/atendimento", rota(async (req, res) => {
  const { nome, cpf, tipo } = req.body || {};

  if (!nome || !cpf) {
    return res.status(400).json({ erro: "Nome e CPF são obrigatórios." });
  }

  const paciente = await inserir("pacientes", {
    nome,
    cpf,
    tipo,
    status: "triagem",
    createdAt: new Date()
  });

  res.json({ sucesso: true, paciente });
}));

// ===============================
// TRIAGEM
// ===============================

app.post("/triagem", rota(async (req, res) => {
  const temperatura = Number(req.body.temperatura);
  let risco = req.body.risco;

  if (temperatura >= 39) risco = "vermelho";
  else if (temperatura >= 38 && risco !== "vermelho") risco = "amarelo";
  else if (!risco) risco = "verde";

  const triagem = await inserir("triagens", {
    nome: req.body.nome,
    sintoma: req.body.sintoma,
    temperatura,
    alergia: req.body.alergia,
    observacao: req.body.observacao,
    risco,
    status: "aguardando_medico",
    createdAt: new Date()
  });

  // Envia o paciente para a fila do médico (um por triagem)
  const paciente = (await listar("pacientes")).find(p =>
    req.body.pacienteId
      ? p.id === Number(req.body.pacienteId)
      : p.nome === req.body.nome && p.status === "triagem"
  );

  if (paciente) {
    await pool.query(
      `UPDATE pacientes SET dados = jsonb_set(dados, '{status}', '"aguardando_medico"') WHERE id = $1`,
      [paciente.id]
    );
  }

  res.json({ sucesso: true, triagem });
}));

app.get("/triagens", rota(async (req, res) => {
  res.json(await listar("triagens"));
}));

// ===============================
// MEDICAÇÕES E CONSULTAS
// ===============================

app.get("/lista-medicacoes", (req, res) => {
  res.json([
    "Dipirona",
    "Paracetamol",
    "Ibuprofeno",
    "Amoxicilina",
    "Azitromicina",
    "Loratadina",
    "Omeprazol",
    "Buscopan",
    "Dramin",
    "Soro fisiológico"
  ]);
});

app.post("/consulta", rota(async (req, res) => {
  const consulta = await inserir("consultas", {
    paciente: req.body.paciente,
    diagnostico: req.body.diagnostico,
    medicacao: req.body.medicacao,
    obs: req.body.obs,
    createdAt: new Date()
  });

  res.json({ sucesso: true, consulta });
}));

app.get("/medicacoes", rota(async (req, res) => {
  res.json(await listar("consultas"));
}));

app.get("/pacientes-medico", rota(async (req, res) => {
  const pacientes = await listar("pacientes");
  res.json(pacientes.filter(p => p.status === "aguardando_medico"));
}));

// ===============================
// ROTA PRINCIPAL E SERVIDOR
// ===============================

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "../frontend/index.html"));
});

// Local: inicia o servidor. Vercel: usa o app exportado.
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`Servidor rodando na porta ${PORT}`));
}

module.exports = app;
