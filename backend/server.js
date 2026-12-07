const express = require("express");
const fs = require("fs");
const path = require("path");
const cors = require("cors");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const clientesAtualizacoes = new Set();
const DB_FILE = process.env.DATA_FILE || path.join(__dirname, "db.json");

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "../frontend")));

function notificarAtualizacao() {
    const evento = `event: atualizacao\ndata: ${JSON.stringify({ em: new Date().toISOString() })}\n\n`;
    for (const cliente of clientesAtualizacoes) cliente.write(evento);
}

function bancoPadrao() {
    return { usuarios: [], pacientes: [], triagens: [], consultas: [], altas: [], chamadas: [], estoque: [] };
}

function lerBanco() {
    if (!fs.existsSync(DB_FILE)) {
        const banco = bancoPadrao();
        salvarBanco(banco);
        return banco;
    }

    const conteudo = fs.readFileSync(DB_FILE, "utf8");
    if (!conteudo.trim()) {
        const banco = bancoPadrao();
        salvarBanco(banco);
        return banco;
    }

    const banco = JSON.parse(conteudo);
    for (const chave of Object.keys(bancoPadrao())) {
        if (!Array.isArray(banco[chave])) banco[chave] = [];
    }
    return banco;
}

function salvarBanco(banco) {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    fs.writeFileSync(DB_FILE, JSON.stringify(banco, null, 2), "utf8");
    notificarAtualizacao();
}

app.get("/health", (req, res) => res.status(200).json({ status: "ok" }));

app.get("/eventos", (req, res) => {
    res.set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
    });
    res.flushHeaders();
    res.write("retry: 3000\n\n");
    clientesAtualizacoes.add(res);
    const keepAlive = setInterval(() => res.write(": keep-alive\n\n"), 25000);
    res.on("close", () => {
        clearInterval(keepAlive);
        clientesAtualizacoes.delete(res);
    });
});

app.get("/", (req, res) => res.sendFile(path.join(__dirname, "../frontend/index.html")));

app.post("/login", (req, res) => {
    try {
        const { usuario, senha } = req.body;
        if (!usuario || !senha) return res.status(400).json({ erro: "Digite o usuário e a senha." });
        const encontrado = lerBanco().usuarios.find(u =>
            u.usuario.toLowerCase() === usuario.trim().toLowerCase() && u.senha === senha
        );
        if (!encontrado) return res.status(401).json({ erro: "Usuário ou senha incorretos." });
        res.json({ usuario: encontrado.usuario, tipo: encontrado.tipo });
    } catch (erro) {
        console.error("Erro no login:", erro);
        res.status(500).json({ erro: "Erro interno ao realizar login." });
    }
});

app.post("/usuarios", (req, res) => {
    try {
        const { usuario, senha, tipo } = req.body;
        const setoresPermitidos = ["atendimento", "triagem", "medico", "alta"];
        if (typeof usuario !== "string" || typeof senha !== "string" || !usuario.trim() || !senha.trim() || !setoresPermitidos.includes(tipo)) {
            return res.status(400).json({ erro: "Preencha todos os campos corretamente." });
        }
        const banco = lerBanco();
        const nome = usuario.trim();
        if (banco.usuarios.some(u => u.usuario.toLowerCase() === nome.toLowerCase())) {
            return res.status(409).json({ erro: "Esse usuário já está cadastrado." });
        }
        banco.usuarios.push({ usuario: nome, senha, tipo });
        salvarBanco(banco);
        res.status(201).json({ mensagem: "Usuário cadastrado com sucesso!", usuario: nome, tipo });
    } catch (erro) {
        console.error("Erro ao cadastrar usuário:", erro);
        res.status(500).json({ erro: "Não foi possível cadastrar o usuário." });
    }
});

app.get("/usuarios", (req, res) => {
    try {
        res.json(lerBanco().usuarios.map(({ usuario, tipo }) => ({ usuario, tipo })));
    } catch (erro) {
        console.error("Erro ao listar usuários:", erro);
        res.status(500).json({ erro: "Não foi possível listar os usuários." });
    }
});

app.post("/atendimento", (req, res) => {
    try {
        const { nome, cpf, tipo } = req.body;
        if (!nome || !String(nome).trim()) return res.status(400).json({ erro: "Digite o nome do paciente." });
        const banco = lerBanco();
        const paciente = {
            id: Date.now(), nome: String(nome).trim(), cpf: cpf || "", tipo: tipo || "Particular",
            status: "aguardando_triagem", criadoEm: new Date().toISOString()
        };
        banco.pacientes.push(paciente);
        salvarBanco(banco);
        res.status(201).json({ mensagem: "Paciente cadastrado com sucesso!", paciente });
    } catch (erro) {
        console.error("Erro no atendimento:", erro);
        res.status(500).json({ erro: "Não foi possível salvar o paciente." });
    }
});

app.get("/atendimentos", (req, res) => {
    try {
        res.json(lerBanco().pacientes.filter(p => p.status === "aguardando_triagem" && !p.ocultoDaFila));
    } catch (erro) {
        console.error("Erro ao listar pacientes:", erro);
        res.status(500).json({ erro: "Não foi possível carregar os pacientes." });
    }
});

// A exclusão da fila é uma marca persistida no JSON para manter o registro clínico,
// mas impedir que ele reapareça após atualizar ou reabrir o sistema.
app.delete("/fila/:origem/:id", (req, res) => {
    try {
        const { origem, id } = req.params;
        if (origem !== "atendimento" && origem !== "triagem") {
            return res.status(400).json({ erro: "Origem de paciente inválida." });
        }
        const banco = lerBanco();
        const lista = origem === "atendimento" ? banco.pacientes : banco.triagens;
        const paciente = lista.find(item => String(item.id) === id);
        if (!paciente) return res.status(404).json({ erro: "Paciente não encontrado na fila." });
        paciente.ocultoDaFila = true;
        salvarBanco(banco);
        res.json({ mensagem: "Paciente removido da fila. Os dados permanecem salvos." });
    } catch (erro) {
        console.error("Erro ao remover paciente da fila:", erro);
        res.status(500).json({ erro: "Não foi possível remover o paciente da fila." });
    }
});

app.post("/triagem", (req, res) => {
    try {
        const { nome, idade, temperatura, sintomas, alergia } = req.body;
        if (!nome || !String(nome).trim()) return res.status(400).json({ erro: "Digite o nome do paciente." });
        const temp = Number(temperatura);
        let risco = req.body.risco || "verde";
        if (Number.isFinite(temp) && temp >= 39) risco = "vermelho";
        else if (Number.isFinite(temp) && temp >= 38) risco = "amarelo";
        const banco = lerBanco();
        const triagem = {
            id: Date.now(), nome: String(nome).trim(), idade: idade || "", temperatura: temperatura || "",
            sintomas: sintomas || "", alergia: alergia || "", risco, status: "aguardando_medico",
            criadoEm: new Date().toISOString()
        };
        banco.triagens.push(triagem);
        const pacienteAtendimento = banco.pacientes.find(p => p.nome.toLowerCase() === triagem.nome.toLowerCase());
        if (pacienteAtendimento) pacienteAtendimento.status = "triagem_concluida";
        salvarBanco(banco);
        res.status(201).json({ mensagem: "Triagem salva com sucesso!", triagem });
    } catch (erro) {
        console.error("Erro ao salvar triagem:", erro);
        res.status(500).json({ erro: "Não foi possível salvar a triagem." });
    }
});

app.get("/triagens", (req, res) => {
    try {
        res.json(lerBanco().triagens.filter(triagem => !triagem.ocultoDaFila));
    } catch (erro) {
        console.error("Erro ao listar triagens:", erro);
        res.status(500).json({ erro: "Não foi possível carregar as triagens." });
    }
});

app.post("/consulta", (req, res) => {
    try {
        const { paciente, diagnostico, medicacao, medicamentoId, medicamentoNome, quantidadeMedicamento, obs, sintomas } = req.body;
        if (!paciente || !String(paciente).trim()) return res.status(400).json({ erro: "Selecione um paciente." });
        const banco = lerBanco();
        const possuiMedicamento = medicamentoId !== undefined && medicamentoId !== null && String(medicamentoId).trim() !== "";
        let medicamento = null;
        let quantidade = 0;
        let nomeMedicamento = "";
        let avisoEstoque = null;
        if (possuiMedicamento) {
            quantidade = Number(quantidadeMedicamento);
            if (!Number.isInteger(quantidade) || quantidade <= 0) return res.status(400).json({ erro: "Informe uma quantidade válida para a medicação." });
            medicamento = banco.estoque.find(item => String(item.id) === String(medicamentoId));
            nomeMedicamento = medicamento ? medicamento.nome : String(medicamentoNome || "").trim();
            if (!nomeMedicamento) return res.status(400).json({ erro: "O medicamento selecionado não está mais disponível." });
            if (!medicamento) avisoEstoque = `${nomeMedicamento} não está mais cadastrado no estoque; a consulta foi salva sem baixa.`;
            else if (medicamento.quantidade < quantidade) avisoEstoque = `Estoque insuficiente de ${medicamento.nome}; a consulta foi salva sem baixa.`;
            else medicamento.quantidade -= quantidade;
        }
        const consulta = {
            id: Date.now(), paciente: String(paciente).trim(), diagnostico: diagnostico || "",
            medicacao: possuiMedicamento ? `${nomeMedicamento} — ${quantidade} ${medicamento?.unidade || "unidades"}` : medicacao || "",
            medicamentoId: possuiMedicamento ? medicamentoId : null,
            quantidadeMedicamento: possuiMedicamento ? quantidade : 0,
            obs: obs || "", sintomas: sintomas || "", criadoEm: new Date().toISOString()
        };
        banco.consultas.push(consulta);
        salvarBanco(banco);
        res.status(201).json({ mensagem: "Consulta salva com sucesso!", consulta, avisos: avisoEstoque ? [avisoEstoque] : [] });
    } catch (erro) {
        console.error("Erro ao salvar consulta:", erro);
        res.status(500).json({ erro: "Não foi possível salvar a consulta." });
    }
});

app.get("/medicacoes", (req, res) => {
    try { res.json(lerBanco().consultas); }
    catch (erro) { console.error("Erro ao listar medicações:", erro); res.status(500).json({ erro: "Não foi possível carregar as medicações." }); }
});

app.get("/estoque", (req, res) => {
    try { res.json(lerBanco().estoque); }
    catch (erro) { console.error("Erro ao carregar estoque:", erro); res.status(500).json({ erro: "Não foi possível carregar o estoque." }); }
});

app.post("/estoque", (req, res) => {
    try {
        const { nome, quantidade, unidade, categoria } = req.body;
        const nomeMed = typeof nome === "string" ? nome.trim() : "";
        const qtd = Number(quantidade);
        if (!nomeMed || !Number.isInteger(qtd) || qtd < 0) return res.status(400).json({ erro: "Informe o nome do medicamento e uma quantidade válida." });
        const banco = lerBanco();
        if (banco.estoque.some(item => item.nome.toLowerCase() === nomeMed.toLowerCase())) return res.status(409).json({ erro: "Esse medicamento já está cadastrado no estoque." });
        const medicamento = { id: Date.now(), nome: nomeMed, quantidade: qtd, unidade: typeof unidade === "string" ? unidade : "unidades", categoria: typeof categoria === "string" ? categoria : "Geral", criadoEm: new Date().toISOString() };
        banco.estoque.push(medicamento);
        salvarBanco(banco);
        res.status(201).json({ mensagem: "Medicamento cadastrado no estoque.", medicamento });
    } catch (erro) {
        console.error("Erro ao cadastrar medicamento no estoque:", erro);
        res.status(500).json({ erro: "Não foi possível cadastrar o medicamento." });
    }
});

app.patch("/estoque/:id", (req, res) => {
    try {
        const ajuste = Number(req.body.quantidade);
        if (!Number.isInteger(ajuste) || ajuste === 0) return res.status(400).json({ erro: "Informe um ajuste inteiro diferente de zero." });
        const banco = lerBanco();
        const medicamento = banco.estoque.find(item => String(item.id) === req.params.id);
        if (!medicamento) return res.status(404).json({ erro: "Medicamento não encontrado no estoque." });
        if (medicamento.quantidade + ajuste < 0) return res.status(409).json({ erro: "O ajuste deixaria o estoque negativo." });
        medicamento.quantidade += ajuste;
        salvarBanco(banco);
        res.json({ mensagem: "Estoque atualizado.", medicamento });
    } catch (erro) {
        console.error("Erro ao atualizar estoque:", erro);
        res.status(500).json({ erro: "Não foi possível atualizar o estoque." });
    }
});

app.delete("/estoque/:id", (req, res) => {
    try {
        const banco = lerBanco();
        const indice = banco.estoque.findIndex(item => String(item.id) === req.params.id);
        if (indice < 0) return res.status(404).json({ erro: "Medicamento não encontrado no estoque." });
        const [medicamento] = banco.estoque.splice(indice, 1);
        salvarBanco(banco);
        res.json({ mensagem: "Medicamento removido do estoque.", medicamento });
    } catch (erro) {
        console.error("Erro ao remover medicamento do estoque:", erro);
        res.status(500).json({ erro: "Não foi possível remover o medicamento." });
    }
});

app.post("/alta", (req, res) => {
    try {
        const banco = lerBanco();
        const alta = { id: Date.now(), ...req.body, criadoEm: new Date().toISOString() };
        banco.altas.push(alta);
        salvarBanco(banco);
        res.status(201).json({ mensagem: "Alta salva com sucesso!", alta });
    } catch (erro) {
        console.error("Erro ao salvar alta:", erro);
        res.status(500).json({ erro: "Não foi possível salvar a alta." });
    }
});

app.post("/tv/chamar", (req, res) => {
    try {
        const { paciente, triagemId, localTipo, localNumero } = req.body;
        if (!paciente) return res.status(400).json({ erro: "Informe o paciente que será chamado." });
        const banco = lerBanco();
        const triagem = triagemId == null ? null : banco.triagens.find(item => String(item.id) === String(triagemId));
        if (triagemId != null && !triagem) return res.status(404).json({ erro: "Triagem do paciente não encontrada." });
        const chamada = { id: Date.now(), paciente: triagem?.nome || paciente, triagemId: triagem?.id || null, triagem, localTipo: localTipo || "GUICHÊ", localNumero: localNumero || "1", criadaEm: new Date().toISOString() };
        banco.chamadas.unshift(chamada);
        banco.chamadas = banco.chamadas.slice(0, 20);
        salvarBanco(banco);
        res.status(201).json({ mensagem: "Paciente chamado na TV.", chamada });
    } catch (erro) {
        console.error("Erro ao chamar paciente:", erro);
        res.status(500).json({ erro: "Não foi possível chamar o paciente." });
    }
});

app.get("/tv/chamada", (req, res) => {
    try {
        const banco = lerBanco();
        res.json({ chamada: banco.chamadas[0] || null, historico: banco.chamadas.slice(1, 5) });
    } catch (erro) {
        console.error("Erro ao carregar chamadas:", erro);
        res.status(500).json({ erro: "Não foi possível carregar as chamadas.", chamada: null, historico: [] });
    }
});

app.listen(PORT, HOST, () => {
    console.log(`Sentinela iniciado na porta ${PORT} (${HOST})`);
    console.log(`Arquivo de dados: ${DB_FILE}`);
});
