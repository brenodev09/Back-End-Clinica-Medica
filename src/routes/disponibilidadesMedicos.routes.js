
import express from "express";
import db from "../database.js";
import { autenticarToken } from "../middlewares/autenticacao.js";

const router = express.Router();



router.get("/", autenticarToken, async (req, res) => {
    try {
        // Verificar se o usuário pode acessar a listagem
        if (!req.usuario) {
            return res.status(401).json({
                mensagem: "Usuário não autenticado."
            });
        }

        if (
            req.usuario.tipo !== "admin" &&
            req.usuario.tipo !== "medico"
        ) {
            return res.status(403).json({
                mensagem: "Você não tem permissão para visualizar as disponibilidades."
            });
        }

        const { medico_id, ativo } = req.query;

        let sql = `
            SELECT
                d.id,
                d.medico_id,
                u.nome AS nome_medico,
                m.crm,
                m.uf_crm,
                e.nome AS especialidade,
                d.dia_semana,
                d.hora_inicio,
                d.hora_fim,
                d.duracao_consulta_minutos,
                d.intervalo_minutos,
                d.ativo,
                d.criado_em,
                d.atualizado_em
            FROM disponibilidades_medicos d
            INNER JOIN medicos m
                ON m.id = d.medico_id
            INNER JOIN usuarios u
                ON u.id = m.usuario_id
            INNER JOIN especialidades e
                ON e.id = m.especialidade_id
            WHERE 1 = 1
        `;

        const parametros = [];

        // Médico só pode consultar as próprias disponibilidades
        if (req.usuario.tipo === "medico") {
            const [medicos] = await db.query(
                `SELECT id
                 FROM medicos
                 WHERE usuario_id = ?`,
                [req.usuario.id]
            );

            if (medicos.length === 0) {
                return res.status(404).json({
                    mensagem: "Cadastro de médico não encontrado."
                });
            }

            sql += " AND d.medico_id = ?";
            parametros.push(medicos[0].id);
        } else if (medico_id !== undefined) {
            const idMedico = Number(medico_id);

            if (!Number.isInteger(idMedico) || idMedico <= 0) {
                return res.status(400).json({
                    mensagem: "ID do médico inválido."
                });
            }

            sql += " AND d.medico_id = ?";
            parametros.push(idMedico);
        }

        // Filtro opcional: ativo ou inativo
        if (ativo !== undefined) {
            if (ativo !== "true" && ativo !== "false") {
                return res.status(400).json({
                    mensagem: "O parâmetro ativo deve ser true ou false."
                });
            }

            sql += " AND d.ativo = ?";
            parametros.push(ativo === "true" ? 1 : 0);
        }

        sql += `
            ORDER BY
                d.medico_id ASC,
                d.dia_semana ASC,
                d.hora_inicio ASC
        `;

        const [disponibilidades] = await db.query(
            sql,
            parametros
        );

        return res.status(200).json(disponibilidades);

    } catch (error) {
        console.error(
            "Erro ao listar disponibilidades médicas:",
            error
        );

        return res.status(500).json({
            mensagem: "Erro interno ao listar as disponibilidades médicas."
        });
    }
});


router.post("/", autenticarToken, async (req, res) => {
    try {
        const {
            medico_id,
            dia_semana,
            hora_inicio,
            hora_fim,
            duracao_consulta_minutos = 30,
            intervalo_minutos = 10
        } = req.body;

        // 1. Validar campos obrigatórios
        if (
            medico_id === undefined ||
            dia_semana === undefined ||
            !hora_inicio ||
            !hora_fim
        ) {
            return res.status(400).json({
                erro: "Informe o médico, o dia da semana e os horários."
            });
        }

        // 2. Validar tipos e valores numéricos
        const medicoId = Number(medico_id);
        const dia = Number(dia_semana);
        const duracao = Number(duracao_consulta_minutos);
        const intervalo = Number(intervalo_minutos);

        if (
            !Number.isInteger(medicoId) ||
            medicoId <= 0 ||
            !Number.isInteger(dia) ||
            dia < 0 ||
            dia > 6 ||
            !Number.isInteger(duracao) ||
            duracao <= 0 ||
            !Number.isInteger(intervalo) ||
            intervalo < 0
        ) {
            return res.status(400).json({
                erro: "Os valores informados são inválidos."
            });
        }

        // 3. Validar o formato dos horários
        const formatoHora = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

        if (
            !formatoHora.test(hora_inicio) ||
            !formatoHora.test(hora_fim) ||
            hora_inicio >= hora_fim
        ) {
            return res.status(400).json({
                erro: "Informe horários válidos e um fim posterior ao início."
            });
        }

        // 4. Verificar se o médico existe e está ativo
        const sqlMedico = `
            SELECT m.id
            FROM medicos m
            INNER JOIN usuarios u ON u.id = m.usuario_id
            WHERE m.id = ?
              AND u.ativo = TRUE
        `;

        const [medicos] = await db.query(sqlMedico, [medicoId]);

        if (medicos.length === 0) {
            return res.status(404).json({
                erro: "Médico não encontrado ou inativo."
            });
        }

        // 5. Verificar a permissão do usuário
        // Ajuste req.usuario e seus campos conforme seu middleware JWT.
        const usuario = req.usuario;

        if (!usuario) {
            return res.status(401).json({
                erro: "Usuário não autenticado."
            });
        }

        if (usuario.tipo === "medico") {
            const sqlProprioMedico = `
                SELECT id
                FROM medicos
                WHERE usuario_id = ?
            `;

            const [medicoLogado] = await db.query(
                sqlProprioMedico,
                [usuario.id]
            );

            if (
                medicoLogado.length === 0 ||
                medicoLogado[0].id !== medicoId
            ) {
                return res.status(403).json({
                    erro: "Você só pode gerenciar sua própria agenda."
                });
            }
        } else if (usuario.tipo !== "admin") {
            return res.status(403).json({
                erro: "Você não tem permissão para cadastrar disponibilidades."
            });
        }

        // 6. Verificar sobreposição com outras disponibilidades ativas
        const sqlConflito = `
            SELECT id
            FROM disponibilidades_medicos
            WHERE medico_id = ?
              AND dia_semana = ?
              AND ativo = TRUE
              AND hora_inicio < ?
              AND hora_fim > ?
        `;

        const [conflitos] = await db.query(sqlConflito, [
            medicoId,
            dia,
            hora_fim,
            hora_inicio
        ]);

        if (conflitos.length > 0) {
            return res.status(409).json({
                erro: "Esse período se sobrepõe a outra disponibilidade do médico."
            });
        }

        // 7. Cadastrar a disponibilidade
        const sqlInsert = `
            INSERT INTO disponibilidades_medicos (
                medico_id,
                dia_semana,
                hora_inicio,
                hora_fim,
                duracao_consulta_minutos,
                intervalo_minutos
            )
            VALUES (?, ?, ?, ?, ?, ?)
        `;

        const [resultado] = await db.query(sqlInsert, [
            medicoId,
            dia,
            hora_inicio,
            hora_fim,
            duracao,
            intervalo
        ]);

        // 8. Retornar o registro criado
        return res.status(201).json({
            mensagem: "Disponibilidade cadastrada com sucesso!",
            disponibilidade: {
                id: resultado.insertId,
                medico_id: medicoId,
                dia_semana: dia,
                hora_inicio,
                hora_fim,
                duracao_consulta_minutos: duracao,
                intervalo_minutos: intervalo,
                ativo: true
            }
        });

    } catch (error) {
        console.error("Erro ao cadastrar disponibilidade:", error);

        return res.status(500).json({
            erro: "Erro interno ao cadastrar a disponibilidade."
        });
    }
});


router.put("/:id", autenticarToken, async (req, res) => {
    try {
        const disponibilidadeId = Number(req.params.id);

        // 1. Validar o ID da disponibilidade
        if (
            !Number.isInteger(disponibilidadeId) ||
            disponibilidadeId <= 0
        ) {
            return res.status(400).json({
                erro: "ID da disponibilidade inválido."
            });
        }

        const {
            dia_semana,
            hora_inicio,
            hora_fim,
            duracao_consulta_minutos,
            intervalo_minutos
        } = req.body;

        // 2. Validar os campos recebidos
        if (
            dia_semana === undefined ||
            !hora_inicio ||
            !hora_fim ||
            duracao_consulta_minutos === undefined ||
            intervalo_minutos === undefined
        ) {
            return res.status(400).json({
                erro: "Preencha todos os campos da disponibilidade."
            });
        }

        const dia = Number(dia_semana);
        const duracao = Number(duracao_consulta_minutos);
        const intervalo = Number(intervalo_minutos);

        if (
            !Number.isInteger(dia) ||
            dia < 0 ||
            dia > 6 ||
            !Number.isInteger(duracao) ||
            duracao <= 0 ||
            !Number.isInteger(intervalo) ||
            intervalo < 0
        ) {
            return res.status(400).json({
                erro: "Os valores numéricos informados são inválidos."
            });
        }

        // 3. Validar o formato e a ordem dos horários
        const formatoHora =
            /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

        const converterParaSegundos = (hora) => {
            const [h, m, s = 0] = hora.split(":").map(Number);
            return h * 3600 + m * 60 + s;
        };

        if (
            typeof hora_inicio !== "string" ||
            typeof hora_fim !== "string" ||
            !formatoHora.test(hora_inicio) ||
            !formatoHora.test(hora_fim) ||
            converterParaSegundos(hora_inicio) >=
                converterParaSegundos(hora_fim)
        ) {
            return res.status(400).json({
                erro: "Informe horários válidos e um fim posterior ao início."
            });
        }

        // 4. Buscar a disponibilidade existente
        const sqlBusca = `
            SELECT id, medico_id
            FROM disponibilidades_medicos
            WHERE id = ?
        `;

        const [disponibilidades] = await db.query(
            sqlBusca,
            [disponibilidadeId]
        );

        if (disponibilidades.length === 0) {
            return res.status(404).json({
                erro: "Disponibilidade não encontrada."
            });
        }

        const disponibilidadeAtual = disponibilidades[0];
        const usuario = req.usuario;

        if (!usuario) {
            return res.status(401).json({
                erro: "Usuário não autenticado."
            });
        }

        // 5. Verificar as permissões do usuário
        if (usuario.tipo === "medico") {
            const sqlMedico = `
                SELECT id
                FROM medicos
                WHERE usuario_id = ?
            `;

            const [medicos] = await db.query(
                sqlMedico,
                [usuario.id]
            );

            if (
                medicos.length === 0 ||
                Number(medicos[0].id) !==
                    Number(disponibilidadeAtual.medico_id)
            ) {
                return res.status(403).json({
                    erro: "Você só pode editar sua própria agenda."
                });
            }
        } else if (usuario.tipo !== "admin") {
            return res.status(403).json({
                erro: "Você não tem permissão para editar disponibilidades."
            });
        }

        // 6. Verificar conflitos com outras disponibilidades
        const sqlConflito = `
            SELECT id
            FROM disponibilidades_medicos
            WHERE medico_id = ?
              AND dia_semana = ?
              AND ativo = TRUE
              AND id <> ?
              AND hora_inicio < ?
              AND hora_fim > ?
        `;

        const [conflitos] = await db.query(sqlConflito, [
            disponibilidadeAtual.medico_id,
            dia,
            disponibilidadeId,
            hora_fim,
            hora_inicio
        ]);

        if (conflitos.length > 0) {
            return res.status(409).json({
                erro: "O período informado se sobrepõe a outra disponibilidade."
            });
        }

        // 7. Atualizar a disponibilidade
        // O medico_id original é preservado.
        const sqlUpdate = `
            UPDATE disponibilidades_medicos
            SET
                dia_semana = ?,
                hora_inicio = ?,
                hora_fim = ?,
                duracao_consulta_minutos = ?,
                intervalo_minutos = ?
            WHERE id = ?
        `;

        await db.query(sqlUpdate, [
            dia,
            hora_inicio,
            hora_fim,
            duracao,
            intervalo,
            disponibilidadeId
        ]);

        // 8. Retornar os dados atualizados
        return res.status(200).json({
            mensagem: "Disponibilidade atualizada com sucesso!",
            disponibilidade: {
                id: disponibilidadeId,
                medico_id: disponibilidadeAtual.medico_id,
                dia_semana: dia,
                hora_inicio,
                hora_fim,
                duracao_consulta_minutos: duracao,
                intervalo_minutos: intervalo
            }
        });

    } catch (error) {
        console.error("Erro ao editar disponibilidade:", error);

        return res.status(500).json({
            erro: "Erro interno ao editar a disponibilidade."
        });
    }
});

router.patch("/:id/ativar", autenticarToken, async (req, res) => {
    try {
        const disponibilidadeId = Number(req.params.id);

        if (!Number.isInteger(disponibilidadeId) || disponibilidadeId <= 0) {
            return res.status(400).json({ mensagem: "ID da disponibilidade inválido." });
        }

        const [disponibilidades] = await db.query(
            `SELECT id, medico_id, dia_semana, hora_inicio, hora_fim, ativo
             FROM disponibilidades_medicos
             WHERE id = ?`,
            [disponibilidadeId]
        );

        if (disponibilidades.length === 0) {
            return res.status(404).json({ mensagem: "Disponibilidade médica não encontrada." });
        }

        const disponibilidade = disponibilidades[0];

        if (!req.usuario) {
            return res.status(401).json({ mensagem: "Usuário não autenticado." });
        }

        if (req.usuario.tipo === "medico") {
            const [medicos] = await db.query(
                `SELECT id FROM medicos WHERE usuario_id = ?`,
                [req.usuario.id]
            );

            if (medicos.length === 0 || medicos[0].id !== disponibilidade.medico_id) {
                return res.status(403).json({
                    mensagem: "Você não pode ativar a disponibilidade de outro médico."
                });
            }
        } else if (req.usuario.tipo !== "admin") {
            return res.status(403).json({ mensagem: "Você não tem permissão para realizar esta ação." });
        }

        if (disponibilidade.ativo) {
            return res.status(400).json({ mensagem: "Esta disponibilidade já está ativa." });
        }

        // Não reativar se houver sobreposição com outra disponibilidade ativa
        const [conflitos] = await db.query(
            `SELECT id
             FROM disponibilidades_medicos
             WHERE medico_id = ?
               AND dia_semana = ?
               AND ativo = TRUE
               AND id <> ?
               AND hora_inicio < ?
               AND hora_fim > ?`,
            [
                disponibilidade.medico_id,
                disponibilidade.dia_semana,
                disponibilidade.id,
                disponibilidade.hora_fim,
                disponibilidade.hora_inicio
            ]
        );

        if (conflitos.length > 0) {
            return res.status(409).json({
                mensagem: "Não é possível ativar: o período se sobrepõe a outra disponibilidade ativa do médico."
            });
        }

        await db.query(
            `UPDATE disponibilidades_medicos SET ativo = TRUE WHERE id = ?`,
            [disponibilidadeId]
        );

        return res.status(200).json({ mensagem: "Disponibilidade médica ativada com sucesso." });

    } catch (error) {
        console.error("Erro ao ativar disponibilidade:", error);

        return res.status(500).json({
            mensagem: "Erro interno ao ativar a disponibilidade médica."
        });
    }
});


router.patch("/:id/desativar", autenticarToken, async (req, res) => {
    try {
        const disponibilidadeId = Number(req.params.id);

        // Validar o ID
        if (!Number.isInteger(disponibilidadeId) || disponibilidadeId <= 0) {
            return res.status(400).json({
                mensagem: "ID da disponibilidade inválido."
            });
        }

        // Buscar a disponibilidade
        const [disponibilidades] = await db.query(
            `SELECT id, medico_id, ativo
             FROM disponibilidades_medicos
             WHERE id = ?`,
            [disponibilidadeId]
        );

        if (disponibilidades.length === 0) {
            return res.status(404).json({
                mensagem: "Disponibilidade médica não encontrada."
            });
        }

        const disponibilidade = disponibilidades[0];

        // Verificar autenticação
        if (!req.usuario) {
            return res.status(401).json({
                mensagem: "Usuário não autenticado."
            });
        }

        // Verificar permissão
        if (req.usuario.tipo === "medico") {
            const [medicos] = await db.query(
                `SELECT id
                 FROM medicos
                 WHERE usuario_id = ?`,
                [req.usuario.id]
            );

            if (
                medicos.length === 0 ||
                medicos[0].id !== disponibilidade.medico_id
            ) {
                return res.status(403).json({
                    mensagem: "Você não pode desativar a disponibilidade de outro médico."
                });
            }
        } else if (req.usuario.tipo !== "admin") {
            return res.status(403).json({
                mensagem: "Você não tem permissão para realizar esta ação."
            });
        }

        // Verificar se já está desativada
        if (!disponibilidade.ativo) {
            return res.status(400).json({
                mensagem: "Esta disponibilidade já está desativada."
            });
        }

        // Desativar a disponibilidade
        await db.query(
            `UPDATE disponibilidades_medicos
             SET ativo = FALSE
             WHERE id = ?`,
            [disponibilidadeId]
        );

        return res.status(200).json({
            mensagem: "Disponibilidade médica desativada com sucesso."
        });

    } catch (error) {
        console.error("Erro ao desativar disponibilidade:", error);

        return res.status(500).json({
            mensagem: "Erro interno ao desativar a disponibilidade médica."
        });
    }
});





export default router;
