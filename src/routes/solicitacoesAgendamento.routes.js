import express from "express";
import db from "../database.js";
import { autenticarToken } from "../middlewares/autenticacao.js";

const router = express.Router();
const tiposPermitidos = ["reagendamento", "cancelamento"];
const statusPermitidos = ["pendente", "aprovada", "recusada"];

function dataValida(data) {
    if (typeof data !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(data)) {
        return false;
    }

    const dataConsulta = new Date(`${data}T00:00:00Z`);
    return Number.isFinite(dataConsulta.getTime()) && dataConsulta.toISOString().slice(0, 10) === data;
}

async function horarioDisponivel(conexao, medicoId, novaData, novoHorario) {
    const [horarios] = await conexao.execute(
        `WITH horario AS (
            SELECT TIMESTAMP(?, ?) AS inicio
         ), slots AS (
            SELECT
                h.inicio,
                TIMESTAMPADD(MINUTE, d.duracao_consulta_minutos, h.inicio) AS fim
            FROM horario h
            INNER JOIN disponibilidades_medicos d
                ON d.medico_id = ?
                AND d.dia_semana = DAYOFWEEK(h.inicio) - 1
                AND d.ativo = TRUE
            INNER JOIN medicos m ON m.id = d.medico_id
            INNER JOIN usuarios u ON u.id = m.usuario_id
            WHERE u.ativo = TRUE AND u.tipo = 'medico'
              AND TIME(h.inicio) >= d.hora_inicio
              AND TIME_TO_SEC(TIME(h.inicio)) + d.duracao_consulta_minutos * 60 <= TIME_TO_SEC(d.hora_fim)
              AND MOD(
                  TIME_TO_SEC(TIME(h.inicio)) - TIME_TO_SEC(d.hora_inicio),
                  (d.duracao_consulta_minutos + d.intervalo_minutos) * 60
              ) = 0
         )
         SELECT 1
         FROM slots s
         WHERE NOT EXISTS (
             SELECT 1
             FROM bloqueios_agenda b
             WHERE b.medico_id = ? AND b.ativo = TRUE
               AND b.data_hora_inicio < s.fim AND b.data_hora_fim > s.inicio
         )
           AND NOT EXISTS (
             SELECT 1
             FROM agendamentos a
             WHERE a.medico_id = ? AND a.status <> 'cancelado'
               AND a.data_hora_inicio < s.fim AND a.data_hora_fim > s.inicio
         )
         LIMIT 1`,
        [novaData, novoHorario, medicoId, medicoId, medicoId]
    );

    return horarios.length > 0;
}

router.post("/", autenticarToken, async (req, res) => {
    const usuario = req.usuario;

    if (usuario.tipo !== "paciente") {
        return res.status(403).json({ erro: "Somente pacientes podem criar solicitações." });
    }

    const { id_agendamento, tipo, nova_data, novo_horario, motivo } = req.body ?? {};
    const idEmTexto = typeof id_agendamento === "string" && /^\d+$/.test(id_agendamento);
    const agendamentoId = idEmTexto ? Number(id_agendamento) : id_agendamento;

    if (!Number.isSafeInteger(agendamentoId) || agendamentoId <= 0) {
        return res.status(400).json({ erro: "ID do agendamento inválido." });
    }

    if (!tiposPermitidos.includes(tipo)) {
        return res.status(400).json({ erro: "O tipo deve ser 'reagendamento' ou 'cancelamento'." });
    }

    if (motivo != null && (typeof motivo !== "string" || Buffer.byteLength(motivo.trim(), "utf8") > 65535)) {
        return res.status(400).json({ erro: "O motivo deve ser um texto de até 65.535 bytes." });
    }

    const reagendamento = tipo === "reagendamento";
    let novaData = null;
    let novoHorario = null;

    if (reagendamento) {
        if (!dataValida(nova_data) ||
            typeof novo_horario !== "string" ||
            !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(novo_horario)) {
            return res.status(400).json({
                erro: "Informe a nova data em YYYY-MM-DD e o novo horário em HH:mm ou HH:mm:ss."
            });
        }

        novaData = nova_data;
        novoHorario = novo_horario.length === 5 ? `${novo_horario}:00` : novo_horario;
    }

    const motivoFormatado = motivo?.trim() || null;
    let conexao;
    let transacaoIniciada = false;

    try {
        conexao = await db.getConnection();
        await conexao.beginTransaction();
        transacaoIniciada = true;

        const [[agendamento]] = await conexao.execute(
            `SELECT medico_id, status,
                    data_hora_inicio > NOW() AS consulta_futura,
                    TIMESTAMP(?, ?) > NOW() AS novo_horario_futuro
             FROM agendamentos
             WHERE id = ? AND paciente_id = ?
             FOR UPDATE`,
            [novaData, novoHorario, agendamentoId, usuario.id]
        );

        if (!agendamento) {
            return res.status(404).json({ erro: "Agendamento não encontrado." });
        }

        if (agendamento.status !== "agendado") {
            return res.status(409).json({ erro: "Somente consultas com status 'agendado' aceitam solicitações." });
        }

        if (!agendamento.consulta_futura || (reagendamento && !agendamento.novo_horario_futuro)) {
            return res.status(400).json({ erro: "A consulta e o novo horário, quando informado, devem ser futuros." });
        }

        // O bloqueio da consulta serializa esta verificação e a inserção.
        const [[pendente]] = await conexao.execute(
            `SELECT id
             FROM solicitacoes_agendamento
             WHERE id_agendamento = ? AND status = 'pendente'
             LIMIT 1`,
            [agendamentoId]
        );

        if (pendente) {
            return res.status(409).json({ erro: "Já existe uma solicitação pendente para este agendamento." });
        }

        if (reagendamento && !await horarioDisponivel(conexao, agendamento.medico_id, novaData, novoHorario)) {
            return res.status(409).json({ erro: "O horário solicitado está indisponível na agenda do médico." });
        }

        // Revalida os horários no momento da gravação.
        const [resultado] = await conexao.execute(
            `INSERT INTO solicitacoes_agendamento
                (id_agendamento, tipo, nova_data, novo_horario, motivo, status)
             SELECT id, ?, ?, ?, ?, 'pendente'
             FROM agendamentos
             WHERE id = ? AND data_hora_inicio > NOW()
               AND COALESCE(TIMESTAMP(?, ?) > NOW(), TRUE)`,
            [tipo, novaData, novoHorario, motivoFormatado, agendamentoId, novaData, novoHorario]
        );

        if (resultado.affectedRows === 0) {
            return res.status(409).json({ erro: "O horário da consulta ou da solicitação já passou." });
        }

        await conexao.commit();
        transacaoIniciada = false;

        return res.status(201).json({
            mensagem: "Solicitação registrada com sucesso.",
            solicitacao: {
                id: resultado.insertId,
                id_agendamento: agendamentoId,
                tipo,
                nova_data: novaData,
                novo_horario: novoHorario,
                motivo: motivoFormatado,
                status: "pendente"
            }
        });
    } catch (error) {
        console.error("Erro ao registrar solicitação de agendamento:", error);
        return res.status(500).json({ erro: "Erro interno ao registrar solicitação de agendamento." });
    } finally {
        if (conexao) {
            try {
                if (transacaoIniciada) {
                    await conexao.rollback();
                }
                conexao.release();
            } catch (error) {
                conexao.destroy();
                console.error("Erro ao encerrar transação de solicitação de agendamento:", error);
            }
        }
    }
});

router.get("/", autenticarToken, async (req, res) => {
    const usuario = req.usuario;

    if (!["paciente", "admin"].includes(usuario.tipo)) {
        return res.status(403).json({ erro: "Você não tem permissão para listar solicitações." });
    }

    let sql = `
        SELECT
            s.id,
            s.id_agendamento,
            s.tipo,
            DATE_FORMAT(s.nova_data, '%Y-%m-%d') AS nova_data,
            s.novo_horario,
            s.motivo,
            s.status,
            s.solicitado_em,
            s.analisado_por,
            s.analisado_em,
            a.paciente_id,
            up.nome AS nome_paciente,
            a.medico_id,
            um.nome AS nome_medico,
            e.nome AS especialidade,
            a.data_hora_inicio,
            a.data_hora_fim,
            a.status AS status_agendamento,
            a.motivo_consulta
        FROM solicitacoes_agendamento s
        INNER JOIN agendamentos a ON a.id = s.id_agendamento
        INNER JOIN usuarios up ON up.id = a.paciente_id
        INNER JOIN medicos m ON m.id = a.medico_id
        INNER JOIN usuarios um ON um.id = m.usuario_id
        INNER JOIN especialidades e ON e.id = m.especialidade_id
        WHERE 1 = 1`;
    const parametros = [];

    if (usuario.tipo === "paciente") {
        sql += " AND a.paciente_id = ?";
        parametros.push(usuario.id);
    } else {
        const { status, tipo } = req.query;

        if (status !== undefined) {
            if (!statusPermitidos.includes(status)) {
                return res.status(400).json({ erro: "Status de solicitação inválido." });
            }

            sql += " AND s.status = ?";
            parametros.push(status);
        }

        if (tipo !== undefined) {
            if (!tiposPermitidos.includes(tipo)) {
                return res.status(400).json({ erro: "Tipo de solicitação inválido." });
            }

            sql += " AND s.tipo = ?";
            parametros.push(tipo);
        }
    }

    sql += " ORDER BY s.solicitado_em DESC, s.id DESC";

    try {
        const [solicitacoes] = await db.execute(sql, parametros);
        return res.status(200).json(solicitacoes);
    } catch (error) {
        console.error("Erro ao listar solicitações de agendamento:", error);
        return res.status(500).json({ erro: "Erro interno ao listar solicitações de agendamento." });
    }
});

export default router;
