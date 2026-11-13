
import express from "express";
import db from "../database.js";
import { autenticarToken } from "../middlewares/autenticacao.js";

const router = express.Router();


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
            status
        } = req.query;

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
                e.nome AS especialidade,

                a.data_hora_inicio,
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

        // 4. Aplicar permissões conforme o tipo de usuário

        if (usuario.tipo === "paciente") {

            // Paciente visualiza somente seus agendamentos
            sql += " AND a.paciente_id = ?";
            parametros.push(usuario.id);

        } else if (usuario.tipo === "medico") {

            // Médico visualiza somente seus agendamentos
            const sqlMedico = `
                SELECT id
                FROM medicos
                WHERE usuario_id = ?
            `;

            const [medicos] = await db.query(
                sqlMedico,
                [usuario.id]
            );

            if (medicos.length === 0) {
                return res.status(404).json({
                    erro: "Cadastro de médico não encontrado."
                });
            }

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

                if (!Number.isInteger(medicoId) || medicoId <= 0) {
                    return res.status(400).json({
                        erro: "ID do médico inválido."
                    });
                }

                sql += " AND a.medico_id = ?";
                parametros.push(medicoId);
            }

            if (id_paciente !== undefined) {
                const pacienteId = Number(id_paciente);

                if (!Number.isInteger(pacienteId) || pacienteId <= 0) {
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
        sql += " ORDER BY a.data_hora_inicio ASC";

        // 9. Executar consulta
        const [agendamentos] = await db.query(
            sql,
            parametros
        );

        return res.status(200).json(agendamentos);

    } catch (error) {
        console.error("Erro ao listar agendamentos:", error);

        return res.status(500).json({
            erro: "Erro interno ao listar agendamentos."
        });
    }
});



/* ---------- CRIAR AGENDAMENTO ---------- */
router.post("/", autenticarToken, async (req, res) => {
    let conexao;
    let bloqueioAdquirido = false;
    let transacaoIniciada = false;

    const formatoDataHora = /^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

    const horaParaSegundos = (hora) => {
        const [h, m, s] = hora.split(":").map(Number);
        return h * 3600 + m * 60 + s;
    };

    const segundosParaHora = (segundos) => {
        const h = Math.floor(segundos / 3600);
        const m = Math.floor((segundos % 3600) / 60);
        const s = segundos % 60;

        return [h, m, s]
            .map(valor => String(valor).padStart(2, "0"))
            .join(":");
    };

    try {
        const usuario = req.usuario;

        const {
            paciente_id,
            medico_id,
            data_hora_inicio,
            motivo_consulta
        } = req.body;

        // 1. Verificar autenticação e permissões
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

        // 2. Validar os campos obrigatórios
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

        if (
            motivo_consulta !== undefined &&
            motivo_consulta !== null &&
            (typeof motivo_consulta !== "string" || motivo_consulta.trim().length > 500)
        ) {
            return res.status(400).json({
                erro: "O motivo da consulta deve ter até 500 caracteres."
            });
        }

        // 3. Identificar o paciente
        let pacienteId;

        if (usuario.tipo === "paciente") {
            pacienteId = Number(usuario.id);
        } else {
            pacienteId = Number(paciente_id);

            if (!Number.isInteger(pacienteId) || pacienteId <= 0) {
                return res.status(400).json({
                    erro: "Informe um ID de paciente válido."
                });
            }
        }

        // 4. Validar a data e o horário
        const [data, hora] = data_hora_inicio.split(" ");
        const [ano, mes, dia] = data.split("-").map(Number);

        const dataConsulta = new Date(
            Date.UTC(ano, mes - 1, dia)
        );

        if (
            dataConsulta.getUTCFullYear() !== ano ||
            dataConsulta.getUTCMonth() !== mes - 1 ||
            dataConsulta.getUTCDate() !== dia
        ) {
            return res.status(400).json({
                erro: "A data informada é inválida."
            });
        }

        // O servidor deve usar o fuso horário da clínica.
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
        ].map(valor => String(valor).padStart(2, "0")).join(":");

        if (data_hora_inicio <= `${dataAtual} ${horaAtual}`) {
            return res.status(400).json({
                erro: "Não é possível agendar consultas em horários passados."
            });
        }

        // 5. Abrir conexão e obter bloqueio exclusivo
        conexao = await db.getConnection();

        const chaveBloqueio = `agenda:${medicoId}:${data}`;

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

        // 6. Verificar se o paciente existe e está ativo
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

        // 7. Verificar se o médico existe e está ativo
        const [medicos] = await conexao.query(
            `SELECT m.id
             FROM medicos m
             INNER JOIN usuarios u ON u.id = m.usuario_id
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

        // 8. Buscar as disponibilidades do dia
        const diaSemana = dataConsulta.getUTCDay();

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

        // 9. Confirmar se o horário é um slot válido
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

            if (dataHoraFim) break;
        }

        if (!dataHoraFim) {
            return res.status(400).json({
                erro: "O horário solicitado não pertence à disponibilidade do médico."
            });
        }

        // 10. Verificar bloqueios de agenda
        const [bloqueios] = await conexao.query(
            `SELECT id
             FROM bloqueios_agenda
             WHERE medico_id = ?
             AND ativo = TRUE
             AND data_hora_inicio < ?
             AND data_hora_fim > ?`,
            [medicoId, dataHoraFim, data_hora_inicio]
        );

        if (bloqueios.length > 0) {
            return res.status(409).json({
                erro: "O horário está bloqueado na agenda do médico."
            });
        }

        // 11. Verificar conflitos com outros agendamentos
        const [conflitos] = await conexao.query(
            `SELECT id
             FROM agendamentos
             WHERE medico_id = ?
             AND status = 'agendado'
             AND data_hora_inicio < ?
             AND data_hora_fim > ?`,
            [medicoId, dataHoraFim, data_hora_inicio]
        );

        if (conflitos.length > 0) {
            return res.status(409).json({
                erro: "O médico já possui um agendamento nesse período."
            });
        }

        // 12. Cadastrar o agendamento
        const [resultado] = await conexao.query(
            `INSERT INTO agendamentos (
                paciente_id,
                medico_id,
                data_hora_inicio,
                data_hora_fim,
                status,
                motivo_consulta
            )
            VALUES (?, ?, ?, ?, 'agendado', ?)`,
            [
                pacienteId,
                medicoId,
                data_hora_inicio,
                dataHoraFim,
                motivo_consulta?.trim() || null
            ]
        );

        await conexao.commit();
        transacaoIniciada = false;

        return res.status(201).json({
            mensagem: "Agendamento criado com sucesso!",
            agendamento: {
                id: resultado.insertId,
                paciente_id: pacienteId,
                medico_id: medicoId,
                data_hora_inicio,
                data_hora_fim: dataHoraFim,
                status: "agendado",
                motivo_consulta: motivo_consulta?.trim() || null
            }
        });

    } catch (error) {
        console.error("Erro ao criar agendamento:", error);

        return res.status(500).json({
            erro: "Erro interno ao criar agendamento."
        });

    } finally {
        if (conexao) {
            try {
                if (transacaoIniciada) {
                    await conexao.rollback();
                }

                if (bloqueioAdquirido) {
                    await conexao.query(
                        "SELECT RELEASE_LOCK(?)",
                        [`agenda:${Number(req.body.medico_id)}:${req.body.data_hora_inicio.split(" ")[0]}`]
                    );
                }
            } finally {
                conexao.release();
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

        // 3. Buscar o agendamento
        const [agendamentos] = await db.query(
            `SELECT
                id,
                status,
                DATE_FORMAT(data_hora_inicio, '%Y-%m-%d %H:%i:%s') AS data_hora_inicio,
                paciente_id,
                medico_id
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

        // 4. Verificar permissões
        if (usuario.tipo === "paciente") {

            if (Number(usuario.id) !== Number(agendamento.paciente_id)) {
                return res.status(403).json({
                    erro: "Você só pode cancelar seus próprios agendamentos."
                });
            }

        } else if (usuario.tipo === "medico") {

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
                    erro: "Você só pode cancelar agendamentos da sua agenda."
                });
            }

        } else if (usuario.tipo !== "admin") {

            return res.status(403).json({
                erro: "Você não tem permissão para cancelar agendamentos."
            });
        }

        // 5. Verificar o status atual
        if (agendamento.status !== "agendado") {
            return res.status(409).json({
                erro: "Somente agendamentos com status 'agendado' podem ser cancelados."
            });
        }

        // 6. Verificar se a consulta já começou
        // NOW() usa o relógio/fuso configurado no MySQL.
        const [verificacaoHorario] = await db.query(
            `SELECT id
             FROM agendamentos
             WHERE id = ?
             AND data_hora_inicio <= NOW()`,
            [agendamentoId]
        );

        if (verificacaoHorario.length > 0) {
            return res.status(400).json({
                erro: "Não é possível cancelar uma consulta que já começou."
            });
        }

        // 7. Cancelar o agendamento
        const [resultado] = await db.query(
            `UPDATE agendamentos
             SET status = 'cancelado',
                 atualizado_em = NOW()
             WHERE id = ?
             AND status = 'agendado'
             AND data_hora_inicio > NOW()`,
            [agendamentoId]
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
        const { status } = req.body;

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

        // 3. Validar o novo status
        const statusPermitidos = ["concluido", "faltou"];

        if (!statusPermitidos.includes(status)) {
            return res.status(400).json({
                erro: "O status deve ser 'concluido' ou 'faltou'."
            });
        }

        // 4. Buscar o agendamento
        const [agendamentos] = await db.query(
            `SELECT
                id,
                status,
                paciente_id,
                medico_id,
                data_hora_inicio,
                data_hora_fim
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

        // 5. Verificar permissões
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

        } else if (usuario.tipo !== "admin") {
            return res.status(403).json({
                erro: "Você não tem permissão para alterar o status dos agendamentos."
            });
        }

        // 6. Verificar o status atual
        if (agendamento.status !== "agendado") {
            return res.status(409).json({
                erro: "Somente agendamentos com status 'agendado' podem ser atualizados."
            });
        }

        // 7. Verificar se a consulta já terminou
        // NOW() utiliza o fuso horário da sessão MySQL.
        const [verificacaoHorario] = await db.query(
            `SELECT id
             FROM agendamentos
             WHERE id = ?
             AND data_hora_fim <= NOW()`,
            [agendamentoId]
        );

        if (verificacaoHorario.length === 0) {
            return res.status(400).json({
                erro: "A consulta ainda não terminou. Não é possível atualizar seu status."
            });
        }

        // 8. Atualizar o status
        const [resultado] = await db.query(
            `UPDATE agendamentos
             SET status = ?,
                 atualizado_em = NOW()
             WHERE id = ?
             AND status = 'agendado'
             AND data_hora_fim <= NOW()`,
            [status, agendamentoId]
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
