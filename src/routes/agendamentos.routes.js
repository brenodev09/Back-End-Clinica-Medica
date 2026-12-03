
import express from "express";
import db from "../database.js";
import { autenticarToken } from "../middlewares/autenticacao.js";

const router = express.Router();

const formatoRelogioClinica = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
});

// Formato aceito: YYYY-MM-DD HH:mm:ss
const formatoDataHora =
    /^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

// Converter horário para segundos
const horaParaSegundos = (hora) => {
    const [h, m, s] = hora.split(":").map(Number);

    return h * 3600 + m * 60 + s;
};

// Converter segundos para HH:mm:ss
const segundosParaHora = (segundos) => {
    const h = Math.floor(segundos / 3600);
    const m = Math.floor((segundos % 3600) / 60);
    const s = segundos % 60;

    return [h, m, s]
        .map(valor => String(valor).padStart(2, "0"))
        .join(":");
};

function interpretarDataHora(dataHoraInicio) {
    const [data, hora] = dataHoraInicio.split(" ");
    const [ano, mes, dia] = data.split("-").map(Number);
    const dataConsulta = new Date(Date.UTC(ano, mes - 1, dia));

    if (
        dataConsulta.getUTCFullYear() !== ano ||
        dataConsulta.getUTCMonth() !== mes - 1 ||
        dataConsulta.getUTCDate() !== dia
    ) {
        return null;
    }

    return { data, hora, diaSemana: dataConsulta.getUTCDay() };
}

function motivoValido(motivo) {
    return motivo == null || (typeof motivo === "string" && motivo.trim().length <= 500);
}

async function validarHorarioAgenda(conexao, medicoId, data_hora_inicio, horario, ignorarId = null) {
    const { data, hora, diaSemana } = horario;

    const [disponibilidades] = await conexao.query(
        `SELECT
            hora_inicio,
            hora_fim,
            duracao_consulta_minutos,
            intervalo_minutos
         FROM disponibilidades_medicos
         WHERE medico_id = ?
           AND dia_semana = ?
           AND ativo = TRUE`,
        [medicoId, diaSemana]
    );

    let dataHoraFim = null;

    const inicioSolicitado = horaParaSegundos(hora);

    for (const disponibilidade of disponibilidades) {

        const inicioAtendimento = horaParaSegundos(
            disponibilidade.hora_inicio
        );

        const fimAtendimento = horaParaSegundos(
            disponibilidade.hora_fim
        );

        const duracao = Number(
            disponibilidade.duracao_consulta_minutos
        ) * 60;

        const intervalo = Number(
            disponibilidade.intervalo_minutos
        ) * 60;

        if (
            !Number.isInteger(duracao) ||
            duracao <= 0 ||
            !Number.isInteger(intervalo) ||
            intervalo < 0
        ) {
            continue;
        }

        // Gerar os slots conforme a disponibilidade
        for (
            let horario = inicioAtendimento;
            horario + duracao <= fimAtendimento;
            horario += duracao + intervalo
        ) {

            if (horario === inicioSolicitado) {

                dataHoraFim =
                    `${data} ${segundosParaHora(horario + duracao)}`;

                break;
            }
        }

        if (dataHoraFim) {
            break;
        }
    }

    if (!dataHoraFim) {
        return { status: 400, erro: "O horário solicitado não pertence à disponibilidade do médico." };
    }

    const [bloqueios] = await conexao.query(
        `SELECT id
         FROM bloqueios_agenda
         WHERE medico_id = ?
           AND ativo = TRUE
           AND data_hora_inicio < ?
           AND data_hora_fim > ?`,
        [
            medicoId,
            dataHoraFim,
            data_hora_inicio
        ]
    );

    if (bloqueios.length > 0) {
        return { status: 409, erro: "O horário está bloqueado na agenda do médico." };
    }

    // Somente consultas canceladas liberam o horário.
    const parametros = [medicoId, dataHoraFim, data_hora_inicio];
    if (ignorarId !== null) {
        parametros.push(ignorarId);
    }

    const [conflitos] = await conexao.query(
        `SELECT id
         FROM agendamentos
         WHERE medico_id = ?
           AND status <> 'cancelado'
           AND data_hora_inicio < ?
           AND data_hora_fim > ?${ignorarId === null ? "" : " AND id <> ?"}`,
        parametros
    );

    if (conflitos.length > 0) {
        return { status: 409, erro: "O médico já possui um agendamento ou solicitação pendente nesse período." };
    }

    return { dataHoraFim };
}

/* ==========================================
   LISTAR AGENDAMENTOS
========================================== */

router.get("/", autenticarToken, async (req, res) => {
    try {
        const usuario = req.usuario;

        // 1. Verificar autenticação
        if (!usuario) {
            return res.status(401).json({
                erro: "Usuário não autenticado."
            });
        }

        // 2. Receber filtros
        const {
            id_medico,
            id_paciente,
            data_inicio,
            data_fim,
            status,
            proximos_hoje,
            proxima
        } = req.query;

        const listarProximosHoje = proximos_hoje === "true";
        const listarProxima = proxima === "true";
        if (proxima !== undefined && !listarProxima) {
            return res.status(400).json({ erro: "Filtro proxima inválido." });
        }
        if (listarProxima && usuario.tipo !== "paciente") {
            return res.status(403).json({ erro: "Filtro permitido somente para pacientes." });
        }
        if (proximos_hoje !== undefined && !listarProximosHoje) {
            return res.status(400).json({ erro: "Filtro proximos_hoje inválido." });
        }

        if (listarProximosHoje && usuario.tipo !== "admin") {
            return res.status(403).json({ erro: "Filtro permitido somente para administradores." });
        }

        // 3. Consulta inicial
        let sql = `
            SELECT
                a.id,
                a.paciente_id,
                up.nome AS nome_paciente,
                up.email AS email_paciente,
                up.telefone AS telefone_paciente,

                a.medico_id,
                um.nome AS nome_medico,
                COALESCE(m.foto_perfil, um.foto_perfil) AS foto_medico,
                ${listarProxima ? "DATE_FORMAT(a.data_hora_inicio, '%Y-%m-%d') AS data_local, DATE_FORMAT(a.data_hora_inicio, '%H:%i') AS horario," : ""}
                e.nome AS especialidade,

                a.data_hora_inicio,
                ${listarProximosHoje ? "DATE_FORMAT(a.data_hora_inicio, '%H:%i') AS horario," : ""}
                a.data_hora_fim,
                a.status,
                a.motivo_consulta,
                a.criado_em,
                a.atualizado_em

            FROM agendamentos a

            INNER JOIN usuarios up
                ON up.id = a.paciente_id

            INNER JOIN medicos m
                ON m.id = a.medico_id

            INNER JOIN usuarios um
                ON um.id = m.usuario_id

            INNER JOIN especialidades e
                ON e.id = m.especialidade_id

            WHERE 1 = 1
        `;

        const parametros = [];

        // 4. Permissões por perfil
        if (usuario.tipo === "paciente") {

            // Paciente visualiza somente suas consultas
            sql += " AND a.paciente_id = ?";
            parametros.push(usuario.id);

        } else if (usuario.tipo === "medico") {

            // Buscar cadastro do médico autenticado
            const [medicos] = await db.query(
                `SELECT id
                 FROM medicos
                 WHERE usuario_id = ?`,
                [usuario.id]
            );

            if (medicos.length === 0) {
                return res.status(404).json({
                    erro: "Cadastro de médico não encontrado."
                });
            }

            // Médico visualiza somente sua agenda
            sql += " AND a.medico_id = ?";
            parametros.push(medicos[0].id);

        } else if (usuario.tipo !== "admin") {

            return res.status(403).json({
                erro: "Você não tem permissão para listar agendamentos."
            });
        }

        // 5. Filtros exclusivos do administrador
        if (usuario.tipo === "admin") {

            if (id_medico !== undefined) {
                const medicoId = Number(id_medico);

                if (
                    !Number.isInteger(medicoId) ||
                    medicoId <= 0
                ) {
                    return res.status(400).json({
                        erro: "ID do médico inválido."
                    });
                }

                sql += " AND a.medico_id = ?";
                parametros.push(medicoId);
            }

            if (id_paciente !== undefined) {
                const pacienteId = Number(id_paciente);

                if (
                    !Number.isInteger(pacienteId) ||
                    pacienteId <= 0
                ) {
                    return res.status(400).json({
                        erro: "ID do paciente inválido."
                    });
                }

                sql += " AND a.paciente_id = ?";
                parametros.push(pacienteId);
            }
        }

        // 6. Filtrar por período
        if (data_inicio) {
            sql += " AND a.data_hora_inicio >= ?";
            parametros.push(data_inicio);
        }

        if (data_fim) {
            sql += " AND a.data_hora_inicio <= ?";
            parametros.push(data_fim);
        }

        // 7. Filtrar por status
        const statusPermitidos = [
            "pendente",
            "agendado",
            "cancelado",
            "concluido",
            "faltou"
        ];

        if (status !== undefined) {

            if (!statusPermitidos.includes(status)) {
                return res.status(400).json({
                    erro: "Status de agendamento inválido."
                });
            }

            sql += " AND a.status = ?";
            parametros.push(status);
        }

        // 8. Ordenar por data e horário
        if (listarProximosHoje || listarProxima) {
            const { year, month, day, hour, minute, second } = Object.fromEntries(
                formatoRelogioClinica.formatToParts(new Date()).map(({ type, value }) => [type, value])
            );
            const hoje = `${year}-${month}-${day}`;
            const agora = `${hoje} ${hour}:${minute}:${second}`;

            // O DATETIME da agenda armazena a hora local da clínica.
            sql += ` AND a.status IN ('pendente', 'agendado')`;
            if (listarProxima) {
                sql += " AND a.data_hora_inicio > ?";
                parametros.push(agora);
            } else {
                sql += " AND a.data_hora_inicio >= ? AND a.data_hora_inicio < DATE_ADD(DATE(?), INTERVAL 1 DAY)";
                parametros.push(agora, hoje);
            }
        }

        sql += " ORDER BY a.data_hora_inicio ASC";
        if (listarProximosHoje) {
            sql += ", a.id ASC LIMIT 5";
        } else if (listarProxima) {
            sql += ", a.id ASC LIMIT 1";
        }

        // 9. Executar consulta
        const [agendamentos] = await db.query(
            sql,
            parametros
        );

        return res.status(200).json(agendamentos);

    } catch (error) {
        console.error(
            "Erro ao listar agendamentos:",
            error
        );

        return res.status(500).json({
            erro: "Erro interno ao listar agendamentos."
        });
    }
});


/* ==========================================
   CRIAR AGENDAMENTO
========================================== */

router.post("/", autenticarToken, async (req, res) => {
    let conexao;
    let bloqueioAdquirido = false;
    let transacaoIniciada = false;
    let chaveBloqueio = null;


    try {
        const usuario = req.usuario;

        const {
            paciente_id,
            medico_id,
            data_hora_inicio,
            motivo_consulta
        } = req.body;

        // ======================================
        // 1. AUTENTICAÇÃO E PERMISSÕES
        // ======================================

        if (!usuario) {
            return res.status(401).json({
                erro: "Usuário não autenticado."
            });
        }

        if (!["paciente", "admin"].includes(usuario.tipo)) {
            return res.status(403).json({
                erro: "Você não tem permissão para criar agendamentos."
            });
        }

        // ======================================
        // 2. VALIDAR CAMPOS
        // ======================================

        const medicoId = Number(medico_id);

        if (
            !Number.isInteger(medicoId) ||
            medicoId <= 0 ||
            typeof data_hora_inicio !== "string" ||
            !formatoDataHora.test(data_hora_inicio)
        ) {
            return res.status(400).json({
                erro: "Informe um médico e uma data/hora válidos no formato YYYY-MM-DD HH:mm:ss."
            });
        }

        if (!motivoValido(motivo_consulta)) {
            return res.status(400).json({
                erro: "O motivo da consulta deve ter até 500 caracteres."
            });
        }

        // ======================================
        // 3. IDENTIFICAR PACIENTE
        // ======================================

        let pacienteId;

        if (usuario.tipo === "paciente") {

            // Paciente não pode agendar para outro usuário
            pacienteId = Number(usuario.id);

        } else {

            // Administrador pode selecionar o paciente
            pacienteId = Number(paciente_id);

            if (
                !Number.isInteger(pacienteId) ||
                pacienteId <= 0
            ) {
                return res.status(400).json({
                    erro: "Informe um ID de paciente válido."
                });
            }
        }

        // ======================================
        // 4. VALIDAR DATA E HORÁRIO
        // ======================================

        const horario = interpretarDataHora(data_hora_inicio);

        if (!horario) {
            return res.status(400).json({
                erro: "A data informada é inválida."
            });
        }

        const { data } = horario;

        // O servidor deve usar o fuso da clínica.
        const agora = new Date();

        const dataAtual = [
            agora.getFullYear(),
            String(agora.getMonth() + 1).padStart(2, "0"),
            String(agora.getDate()).padStart(2, "0")
        ].join("-");

        const horaAtual = [
            agora.getHours(),
            agora.getMinutes(),
            agora.getSeconds()
        ]
            .map(valor => String(valor).padStart(2, "0"))
            .join(":");

        if (data_hora_inicio <= `${dataAtual} ${horaAtual}`) {
            return res.status(400).json({
                erro: "Não é possível agendar consultas em horários passados."
            });
        }

        // ======================================
        // 5. ABRIR CONEXÃO E BLOQUEAR AGENDA
        // ======================================

        conexao = await db.getConnection();

        // Bloqueio exclusivo por médico e data
        chaveBloqueio = `agenda:${medicoId}:${data}`;

        const [[resultadoBloqueio]] = await conexao.query(
            "SELECT GET_LOCK(?, 10) AS adquirido",
            [chaveBloqueio]
        );

        if (resultadoBloqueio.adquirido !== 1) {
            return res.status(503).json({
                erro: "A agenda está sendo atualizada. Tente novamente."
            });
        }

        bloqueioAdquirido = true;

        await conexao.beginTransaction();
        transacaoIniciada = true;

        // ======================================
        // 6. VERIFICAR PACIENTE
        // ======================================

        const [pacientes] = await conexao.query(
            `SELECT id
             FROM usuarios
             WHERE id = ?
               AND tipo = 'paciente'
               AND ativo = TRUE`,
            [pacienteId]
        );

        if (pacientes.length === 0) {
            return res.status(404).json({
                erro: "Paciente não encontrado ou inativo."
            });
        }

        // ======================================
        // 7. VERIFICAR MÉDICO
        // ======================================

        const [medicos] = await conexao.query(
            `SELECT m.id
             FROM medicos m
             INNER JOIN usuarios u
                ON u.id = m.usuario_id
             WHERE m.id = ?
               AND u.ativo = TRUE
               AND u.tipo = 'medico'`,
            [medicoId]
        );

        if (medicos.length === 0) {
            return res.status(404).json({
                erro: "Médico não encontrado ou inativo."
            });
        }

        const { dataHoraFim, status, erro } = await validarHorarioAgenda(
            conexao, medicoId, data_hora_inicio, horario
        );

        if (erro) {
            return res.status(status).json({ erro });
        }

        // ======================================
        // 12. CRIAR SOLICITAÇÃO DE AGENDAMENTO
        // ======================================

        /*
          NOVA REGRA:

          O agendamento não é confirmado
          automaticamente.

          Ele é criado como "pendente".

          A confirmação será realizada
          posteriormente pelo administrador.
        */

        const motivoConsulta =
            motivo_consulta?.trim() || null;

        const [resultado] = await conexao.query(
            `INSERT INTO agendamentos (
                paciente_id,
                medico_id,
                data_hora_inicio,
                data_hora_fim,
                status,
                motivo_consulta
            )
            VALUES (?, ?, ?, ?, 'pendente', ?)`,
            [
                pacienteId,
                medicoId,
                data_hora_inicio,
                dataHoraFim,
                motivoConsulta
            ]
        );

        // ======================================
        // 13. CONFIRMAR TRANSAÇÃO
        // ======================================

        await conexao.commit();
        transacaoIniciada = false;

        // ======================================
        // 14. RETORNAR RESPOSTA
        // ======================================

        return res.status(201).json({
            mensagem: "Solicitação de agendamento registrada com sucesso! Aguarde a confirmação da clínica.",
            agendamento: {
                id: resultado.insertId,
                paciente_id: pacienteId,
                medico_id: medicoId,
                data_hora_inicio,
                data_hora_fim: dataHoraFim,
                status: "pendente",
                motivo_consulta: motivoConsulta
            }
        });

    } catch (error) {

        console.error(
            "Erro ao criar agendamento:",
            error
        );

        return res.status(500).json({
            erro: "Erro interno ao criar agendamento."
        });

    } finally {

        // ======================================
        // 15. LIMPAR TRANSAÇÃO E BLOQUEIO
        // ======================================

        if (conexao) {
            try {

                // Desfazer transação não concluída
                if (transacaoIniciada) {
                    await conexao.rollback();
                }

                // Liberar bloqueio exclusivo
                if (bloqueioAdquirido && chaveBloqueio) {
                    await conexao.query(
                        "SELECT RELEASE_LOCK(?)",
                        [chaveBloqueio]
                    );
                }

            } finally {
                conexao.release();
            }
        }
    }
});

router.patch("/:id", autenticarToken, async (req, res) => {
    const usuario = req.usuario;
    const agendamentoId = Number(req.params.id);
    const { data_hora_inicio, motivo_consulta } = req.body ?? {};

    if (!usuario) {
        return res.status(401).json({ erro: "Usuário não autenticado." });
    }

    if (!["paciente", "admin"].includes(usuario.tipo)) {
        return res.status(403).json({ erro: "Você não tem permissão para editar agendamentos." });
    }

    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(agendamentoId) || agendamentoId <= 0) {
        return res.status(400).json({ erro: "ID do agendamento inválido." });
    }

    if (data_hora_inicio === undefined && motivo_consulta === undefined) {
        return res.status(400).json({ erro: "Informe a data/hora ou o motivo da consulta." });
    }

    if (!motivoValido(motivo_consulta)) {
        return res.status(400).json({ erro: "O motivo da consulta deve ter até 500 caracteres." });
    }

    let horario;
    if (data_hora_inicio !== undefined) {
        if (typeof data_hora_inicio !== "string" || !formatoDataHora.test(data_hora_inicio)) {
            return res.status(400).json({ erro: "Informe a data/hora no formato YYYY-MM-DD HH:mm:ss." });
        }

        horario = interpretarDataHora(data_hora_inicio);
        if (!horario) {
            return res.status(400).json({ erro: "A data informada é inválida." });
        }
    }

    const sqlAgendamento = `
        SELECT paciente_id, medico_id, status, motivo_consulta, atualizado_em,
               DATE_FORMAT(data_hora_inicio, '%Y-%m-%d %H:%i:%s') AS inicio,
               DATE_FORMAT(data_hora_fim, '%Y-%m-%d %H:%i:%s') AS fim,
               data_hora_inicio > NOW() AS futuro
        FROM agendamentos
        WHERE id = ?`;
    let conexao;
    let transacaoIniciada = false;
    const bloqueiosAgenda = [];

    try {
        conexao = await db.getConnection();
        const [[original]] = await conexao.execute(sqlAgendamento, [agendamentoId]);

        if (!original) {
            return res.status(404).json({ erro: "Agendamento não encontrado." });
        }

        if (usuario.tipo === "paciente" && String(usuario.id) !== String(original.paciente_id)) {
            return res.status(403).json({ erro: "Você só pode editar seus próprios agendamentos." });
        }

        if (original.status !== "pendente" || !original.futuro) {
            return res.status(409).json({ erro: "Somente consultas pendentes que ainda não começaram podem ser editadas." });
        }

        const dataOriginal = original.inicio.slice(0, 10);
        const datas = [...new Set([dataOriginal, horario?.data ?? dataOriginal])].sort();

        // Adquirir os bloqueios sempre na mesma ordem, inclusive em trocas entre duas datas.
        for (const data of datas) {
            const chave = `agenda:${original.medico_id}:${data}`;
            const [[bloqueio]] = await conexao.execute("SELECT GET_LOCK(?, 10) AS adquirido", [chave]);

            if (bloqueio.adquirido !== 1) {
                return res.status(503).json({ erro: "A agenda está sendo atualizada. Tente novamente." });
            }

            bloqueiosAgenda.push(chave);
        }

        await conexao.beginTransaction();
        transacaoIniciada = true;

        const [[atual]] = await conexao.execute(`${sqlAgendamento} FOR UPDATE`, [agendamentoId]);

        if (
            !atual || atual.status !== "pendente" || !atual.futuro ||
            atual.medico_id !== original.medico_id || atual.paciente_id !== original.paciente_id ||
            atual.inicio !== original.inicio || atual.fim !== original.fim ||
            atual.motivo_consulta !== original.motivo_consulta ||
            Number(atual.atualizado_em) !== Number(original.atualizado_em)
        ) {
            return res.status(409).json({ erro: "O agendamento foi alterado ou não está mais disponível para edição." });
        }

        const inicio = data_hora_inicio ?? atual.inicio;
        let fim = atual.fim;

        if (horario) {
            const [[{ futuro }]] = await conexao.execute("SELECT CAST(? AS DATETIME) > NOW() AS futuro", [inicio]);
            if (!futuro) {
                return res.status(400).json({ erro: "Não é possível agendar consultas em horários passados." });
            }

            const { dataHoraFim, status, erro } = await validarHorarioAgenda(
                conexao, atual.medico_id, inicio, horario, agendamentoId
            );

            if (erro) {
                return res.status(status).json({ erro });
            }

            fim = dataHoraFim;
        }

        const motivo = motivo_consulta === undefined ? atual.motivo_consulta : motivo_consulta?.trim() || null;
        const [resultado] = await conexao.execute(
            `UPDATE agendamentos
             SET data_hora_inicio = ?, data_hora_fim = ?, motivo_consulta = ?, atualizado_em = NOW()
             WHERE id = ? AND status = 'pendente'
               AND data_hora_inicio = ? AND data_hora_inicio > NOW()
               AND CAST(? AS DATETIME) > NOW()`,
            [inicio, fim, motivo, agendamentoId, atual.inicio, inicio]
        );

        if (resultado.affectedRows !== 1) {
            return res.status(409).json({ erro: "O agendamento não está mais disponível para edição." });
        }

        await conexao.commit();
        transacaoIniciada = false;

        return res.status(200).json({
            mensagem: "Agendamento atualizado com sucesso.",
            agendamento: {
                id: agendamentoId,
                paciente_id: atual.paciente_id,
                medico_id: atual.medico_id,
                data_hora_inicio: inicio,
                data_hora_fim: fim,
                status: "pendente",
                motivo_consulta: motivo
            }
        });
    } catch (error) {
        console.error("Erro ao editar agendamento:", error);
        return res.status(500).json({ erro: "Erro interno ao editar agendamento." });
    } finally {
        if (conexao) {
            try {
                if (transacaoIniciada) {
                    await conexao.rollback();
                }

                for (const chave of bloqueiosAgenda.reverse()) {
                    await conexao.execute("SELECT RELEASE_LOCK(?)", [chave]);
                }

                conexao.release();
            } catch (error) {
                conexao.destroy();
                console.error("Erro ao encerrar edição de agendamento:", error);
            }
        }
    }
});

router.patch("/:id/cancelar", autenticarToken, async (req, res) => {
    try {
        const agendamentoId = Number(req.params.id);

        // 1. Validar ID
        if (!Number.isInteger(agendamentoId) || agendamentoId <= 0) {
            return res.status(400).json({
                erro: "ID do agendamento inválido."
            });
        }

        // 2. Verificar autenticação
        const usuario = req.usuario;

        if (!usuario) {
            return res.status(401).json({
                erro: "Usuário não autenticado."
            });
        }

        const ehPaciente = usuario.tipo === "paciente";

        if (!ehPaciente && usuario.tipo !== "admin") {
            return res.status(403).json({
                erro: "Você não tem permissão para cancelar agendamentos."
            });
        }

        // 3. Buscar o agendamento e verificar se a consulta já começou
        const [agendamentos] = await db.query(
            `SELECT
                status,
                paciente_id,
                data_hora_inicio > NOW() AS antes_do_inicio
             FROM agendamentos
             WHERE id = ?`,
            [agendamentoId]
        );

        if (agendamentos.length === 0) {
            return res.status(404).json({
                erro: "Agendamento não encontrado."
            });
        }

        const agendamento = agendamentos[0];

        // 4. Verificar se o paciente é titular da consulta
        if (ehPaciente && String(usuario.id) !== String(agendamento.paciente_id)) {
            return res.status(403).json({
                erro: "Você só pode cancelar seus próprios agendamentos."
            });
        }

        // 5. Verificar o status atual
        if (ehPaciente && agendamento.status === "agendado") {
            return res.status(409).json({
                erro: "Para cancelar uma consulta confirmada, é necessário solicitar o cancelamento à clínica."
            });
        }

        if (!["pendente", "agendado"].includes(agendamento.status)) {
            return res.status(409).json({
                erro: "Somente consultas pendentes ou agendadas podem ser canceladas."
            });
        }

        // 6. Verificar se a consulta já começou
        if (!agendamento.antes_do_inicio) {
            return res.status(400).json({
                erro: "Não é possível cancelar uma consulta que já começou."
            });
        }

        // 7. Revalidar o titular, o status e o horário no UPDATE
        const [resultado] = await db.query(
            `UPDATE agendamentos
             SET status = 'cancelado',
                 atualizado_em = NOW()
             WHERE id = ?
             AND paciente_id = ?
             AND status = ?
             AND data_hora_inicio > NOW()`,
            [agendamentoId, agendamento.paciente_id, agendamento.status]
        );

        if (resultado.affectedRows === 0) {
            return res.status(409).json({
                erro: "O agendamento não está mais disponível para cancelamento."
            });
        }

        return res.status(200).json({
            mensagem: "Agendamento cancelado com sucesso."
        });

    } catch (error) {
        console.error("Erro ao cancelar agendamento:", error);

        return res.status(500).json({
            erro: "Erro interno ao cancelar o agendamento."
        });
    }
});


/* ---------- ATUALIZAR STATUS DO AGENDAMENTO ---------- */
router.patch("/:id/status", autenticarToken, async (req, res) => {
    try {
        const agendamentoId = Number(req.params.id);
        const status = req.body?.status;

        // 1. Validar ID do agendamento
        if (!Number.isInteger(agendamentoId) || agendamentoId <= 0) {
            return res.status(400).json({
                erro: "ID do agendamento inválido."
            });
        }

        // 2. Verificar autenticação
        const usuario = req.usuario;

        if (!usuario) {
            return res.status(401).json({
                erro: "Usuário não autenticado."
            });
        }

        if (!["admin", "medico"].includes(usuario.tipo)) {
            return res.status(403).json({
                erro: "Você não tem permissão para alterar o status dos agendamentos."
            });
        }

        // 3. Validar o novo status e a permissão para confirmar
        const statusPermitidos = ["agendado", "concluido", "faltou"];

        if (!statusPermitidos.includes(status)) {
            return res.status(400).json({
                erro: "O status deve ser 'agendado', 'concluido' ou 'faltou'."
            });
        }

        const confirmando = status === "agendado";

        if (confirmando && usuario.tipo !== "admin") {
            return res.status(403).json({
                erro: "Somente administradores podem confirmar agendamentos."
            });
        }

        // 4. Buscar o agendamento e verificar os horários no fuso da sessão MySQL
        const [agendamentos] = await db.query(
            `SELECT
                status,
                medico_id,
                data_hora_inicio > NOW() AS antes_do_inicio,
                data_hora_fim <= NOW() AS consulta_terminou
             FROM agendamentos
             WHERE id = ?`,
            [agendamentoId]
        );

        if (agendamentos.length === 0) {
            return res.status(404).json({
                erro: "Agendamento não encontrado."
            });
        }

        const agendamento = agendamentos[0];

        // 5. Verificar se o médico é responsável pelo agendamento
        if (usuario.tipo === "medico") {

            const [medicos] = await db.query(
                `SELECT id
                 FROM medicos
                 WHERE usuario_id = ?`,
                [usuario.id]
            );

            if (
                medicos.length === 0 ||
                Number(medicos[0].id) !== Number(agendamento.medico_id)
            ) {
                return res.status(403).json({
                    erro: "Você só pode alterar o status dos agendamentos da sua agenda."
                });
            }
        }

        // 6. Verificar o status atual
        const statusAtualEsperado = confirmando ? "pendente" : "agendado";

        if (agendamento.status !== statusAtualEsperado) {
            return res.status(409).json({
                erro: confirmando
                    ? "Somente agendamentos com status 'pendente' podem ser confirmados."
                    : "Somente agendamentos com status 'agendado' podem ser atualizados."
            });
        }

        // 7. Verificar a janela de horário da transição
        const horarioPermitido = confirmando
            ? agendamento.antes_do_inicio
            : agendamento.consulta_terminou;

        if (!horarioPermitido) {
            return res.status(400).json({
                erro: confirmando
                    ? "Não é possível confirmar uma consulta que já começou."
                    : "A consulta ainda não terminou. Não é possível atualizar seu status."
            });
        }

        // 8. Revalidar o responsável, o status e o horário no UPDATE
        const condicaoHorario = confirmando
            ? "data_hora_inicio > NOW()"
            : "data_hora_fim <= NOW()";

        const [resultado] = await db.query(
            `UPDATE agendamentos
             SET status = ?,
                 atualizado_em = NOW()
             WHERE id = ?
             AND medico_id = ?
             AND status = ?
             AND ${condicaoHorario}`,
            [status, agendamentoId, agendamento.medico_id, statusAtualEsperado]
        );

        // 9. Verificar se o UPDATE foi realizado
        if (resultado.affectedRows === 0) {
            return res.status(409).json({
                erro: "O agendamento não está mais disponível para atualização."
            });
        }

        return res.status(200).json({
            mensagem: "Status do agendamento atualizado com sucesso.",
            agendamento: {
                id: agendamentoId,
                status
            }
        });

    } catch (error) {
        console.error("Erro ao atualizar o status do agendamento:", error);

        return res.status(500).json({
            erro: "Erro interno ao atualizar o status do agendamento."
        });
    }
});



export default router;
