const express = require("express");
const path = require("path");
const cors = require("cors");
const { Pool } = require("pg");

const app = express();

app.use(express.json());
app.use(cors());
app.use(express.static(path.join(__dirname, "../frontend")));

// Banco de dados: a credencial deve ser configurada em DATABASE_URL no ambiente.
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const TABELAS = ["usuarios", "pacientes", "triagens", "consultas"];
let bancoPronto;

async function prepararBanco() {
  for (const tabela of TABELAS) {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${tabela} (id BIGSERIAL PRIMARY KEY, dados JSONB NOT NULL)`
    );
  }

  const { rowCount } = await pool.query("SELECT 1 FROM usuarios LIMIT 1");
  if (rowCount === 0) {
    const inicial = require("./db.json");
    for (const usuario of inicial.usuarios || []) {
      await inserir("usuarios", usuario);
    }
  }
}

async function inserir(tabela, dados) {
  const { rows } = await pool.query(
    `INSERT INTO ${tabela} (dados) VALUES ($1::jsonb) RETURNING id, dados`,
    [JSON.stringify(dados)]
  );
  return { ...rows[0].dados, id: Number(rows[0].id) };
}

async function listar(tabela) {
  const { rows } = await pool.query(
    `SELECT id, dados FROM ${tabela} ORDER BY id`
  );
  return rows.map(({ id, dados }) => ({ ...dados, id: Number(id) }));
}

function rota(funcao) {
  return async (req, res) => {
    try {
      if (!bancoPronto) {
        bancoPronto = prepararBanco().catch((erro) => {
          bancoPronto = null;
          throw erro;
        });
      }
      await bancoPronto;
      await funcao(req, res);
    } catch (erro) {
      console.error(erro);
      if (!res.headersSent) {
        res.status(500).json({ erro: "Erro no servidor. Veja os logs." });
      }
    }
  };
}

// Login (formato usado pelo frontend).
app.post("/login", rota(async (req, res) => {
  const usuario = String(req.body?.usuario || "").trim();
  const senha = String(req.body?.senha || "").trim();

  if (!usuario || !senha) {
    return res.status(400).json({ erro: "Preencha usuário e senha." });
  }

  const user = (await listar("usuarios")).find((item) =>
    String(item.usuario).trim() === usuario &&
    String(item.senha).trim() === senha
  );

  if (!user) {
    return res.status(401).json({ erro: "Usuário ou senha inválidos." });
  }

  res.json({ sucesso: true, usuario: user.usuario, tipo: user.tipo });
}));

// Cadastro de paciente.
app.post("/atendimento", rota(async (req, res) => {
  const { nome, cpf, tipo } = req.body || {};
  if (!String(nome || "").trim() || !String(cpf || "").trim()) {
    return res.status(400).json({ erro: "Nome e CPF são obrigatórios." });
  }

  const paciente = await inserir("pacientes", {
    ...req.body,
    nome: String(nome).trim(),
    cpf: String(cpf).trim(),
    tipo,
    status: "triagem",
    createdAt: new Date()
  });
  res.json({ sucesso: true, paciente });
}));

// Triagem e atualização do status do paciente correspondente.
app.post("/triagem", rota(async (req, res) => {
  const temperatura = Number(req.body?.temperatura);
  let risco = req.body?.risco;
  if (temperatura >= 39) risco = "vermelho";
  else if (temperatura >= 38 && risco !== "vermelho") risco = "amarelo";
  else if (!risco) risco = "verde";

  const triagem = await inserir("triagens", {
    nome: req.body?.nome,
    sintoma: req.body?.sintoma,
    temperatura,
    alergia: req.body?.alergia,
    observacao: req.body?.observacao,
    risco,
    status: "aguardando_medico",
    createdAt: new Date()
  });

  const pacientes = await listar("pacientes");
  const paciente = pacientes.find((item) => req.body?.pacienteId
    ? item.id === Number(req.body.pacienteId)
    : item.nome === req.body?.nome && item.status === "triagem"
  );
  if (paciente) {
    await pool.query(
      "UPDATE pacientes SET dados = jsonb_set(dados, '{status}', to_jsonb($1::text)) WHERE id = $2",
      ["aguardando_medico", paciente.id]
    );
  }

  res.json({ sucesso: true, triagem });
}));

app.get("/triagens", rota(async (req, res) => {
  res.json(await listar("triagens"));
}));

app.get("/lista-medicacoes", (req, res) => {
  res.json([
    "Dipirona", "Paracetamol", "Ibuprofeno", "Amoxicilina", "Azitromicina",
    "Loratadina", "Omeprazol", "Buscopan", "Dramin", "Soro fisiológico"
  ]);
});

app.post("/consulta", rota(async (req, res) => {
  const consulta = await inserir("consultas", {
    paciente: req.body?.paciente,
    diagnostico: req.body?.diagnostico,
    medicacao: req.body?.medicacao,
    obs: req.body?.obs,
    createdAt: new Date()
  });
  res.json({ sucesso: true, consulta });
}));

app.get("/medicacoes", rota(async (req, res) => {
  res.json(await listar("consultas"));
}));

app.get("/pacientes-medico", rota(async (req, res) => {
  const pacientes = await listar("pacientes");
  res.json(pacientes.filter((paciente) => paciente.status === "aguardando_medico"));
}));

// Compatibilidade com a tela de administração existente.
app.get("/usuarios", rota(async (req, res) => {
  res.json((await listar("usuarios")).map(({ senha, ...usuario }) => usuario));
}));

app.post("/usuarios", rota(async (req, res) => {
  const { usuario, senha, tipo } = req.body || {};
  if (!String(usuario || "").trim() || !String(senha || "").trim() || !tipo) {
    return res.status(400).json({ erro: "Usuário, senha e tipo são obrigatórios." });
  }
  await inserir("usuarios", { usuario: String(usuario).trim(), senha, tipo });
  res.status(201).json({ sucesso: true, mensagem: "Usuário cadastrado com sucesso!" });
}));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "../frontend/index.html"));
});

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`Servidor rodando na porta ${PORT}`));
}

module.exports = app;
