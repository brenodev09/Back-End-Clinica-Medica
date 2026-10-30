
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

        // 2. Verificar permissões
        if (
            usuario.tipo !== "admin" &&
            usuario.tipo !== "medico"
        ) {
            return res.status(403).json({
                erro: "Você não tem permissão para listar bloqueios de agenda."
            });
        }

        // 3. Receber filtros
        const { id_medico, data_inicio, data_fim } = req.query;

        // 4. Consulta inicial
        let sql = `
            SELECT
                b.id,
                b.medico_id,
                u.nome AS nome_medico,
                b.data_hora_inicio,
                b.data_hora_fim,
                b.motivo,
                b.ativo,
                b.criado_por,
                b.criado_em,
                b.atualizado_em
            FROM bloqueios_agenda b
            INNER JOIN medicos m ON m.id = b.medico_id
            INNER JOIN usuarios u ON u.id = m.usuario_id
            WHERE 1 = 1
        `;

        const parametros = [];

        // 5. Médico só pode consultar os próprios bloqueios
        if (usuario.tipo === "medico") {

            const sqlProprioMedico = `
                SELECT id
                FROM medicos
                WHERE usuario_id = ?
            `;

            const [medicos] = await db.query(
                sqlProprioMedico,
                [usuario.id]
            );

            if (medicos.length === 0) {
                return res.status(404).json({
                    erro: "Cadastro de médico não encontrado."
                });
            }

            sql += " AND b.medico_id = ?";
            parametros.push(medicos[0].id);

        } else if (id_medico !== undefined) {

            // Administrador pode filtrar por médico
            const idMedico = Number(id_medico);

            if (!Number.isInteger(idMedico) || idMedico <= 0) {
                return res.status(400).json({
                    erro: "ID do médico inválido."
                });
            }

            sql += " AND b.medico_id = ?";
            parametros.push(idMedico);
        }

        // 6. Filtrar por data inicial
        if (data_inicio) {
            sql += " AND b.data_hora_inicio >= ?";
            parametros.push(data_inicio);
        }

        // 7. Filtrar por data final
        if (data_fim) {
            sql += " AND b.data_hora_inicio <= ?";
            parametros.push(data_fim);
        }

        // 8. Ordenar pelos bloqueios mais recentes
        sql += " ORDER BY b.data_hora_inicio ASC";

        // 9. Executar consulta
        const [bloqueios] = await db.query(sql, parametros);

        return res.status(200).json(bloqueios);

    } catch (error) {
        console.error("Erro ao listar bloqueios:", error);

        return res.status(500).json({
            erro: "Erro interno ao listar bloqueios de agenda."
        });
    }
});


router.post("/", autenticarToken, async (req, res) => {
    try {
        const {
            id_medico,
            data_hora_inicio,
            data_hora_fim,
            motivo
        } = req.body;

        const usuario = req.usuario;

        if (!usuario) {
            return res.status(401).json({
                erro: "Usuário não autenticado."
            });
        }

        if (!data_hora_inicio || !data_hora_fim || !motivo?.trim()) {
            return res.status(400).json({
                erro: "Informe a data inicial, data final e o motivo do bloqueio."
            });
        }

        const formatoData = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/;

        if (
            !formatoData.test(data_hora_inicio) ||
            !formatoData.test(data_hora_fim)
        ) {
            return res.status(400).json({
                erro: "Formato de data inválido. Utilize YYYY-MM-DD HH:mm:ss."
            });
        }

        const inicio = new Date(data_hora_inicio.replace(" ", "T"));
        const fim = new Date(data_hora_fim.replace(" ", "T"));

        if (
            Number.isNaN(inicio.getTime()) ||
            Number.isNaN(fim.getTime()) ||
            inicio >= fim
        ) {
            return res.status(400).json({
                erro: "O período informado é inválido. A data inicial deve ser anterior à final."
            });
        }

        // 5. Identificar o médico responsável
        let medicoId;

        if (usuario.tipo === "admin") {
            if (!Number.isInteger(Number(id_medico)) || Number(id_medico) <= 0) {
                return res.status(400).json({
                    erro: "Informe um ID de médico válido."
                });
            }

            medicoId = Number(id_medico);

        } else if (usuario.tipo === "medico") {

            const sqlProprioMedico = `
                SELECT id
                FROM medicos
                WHERE usuario_id = ?
            `;

            const [medicoLogado] = await db.query(
                sqlProprioMedico,
                [usuario.id]
            );

            if (medicoLogado.length === 0) {
                return res.status(404).json({
                    erro: "Cadastro médico não encontrado."
                });
            }

            medicoId = medicoLogado[0].id;

        } else {
            return res.status(403).json({
                erro: "Você não tem permissão para cadastrar bloqueios de agenda."
            });
        }

        // 6. Verificar se o médico existe e está ativo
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

        // 7. Verificar se já existe outro bloqueio no período
        const sqlConflito = `
            SELECT id
            FROM bloqueios_agenda
            WHERE medico_id = ?
            AND ativo = TRUE
            AND data_hora_inicio < ?
            AND data_hora_fim > ?
        `;

        const [conflitos] = await db.query(sqlConflito, [
            medicoId,
            data_hora_fim,
            data_hora_inicio
        ]);

        if (conflitos.length > 0) {
            return res.status(409).json({
                erro: "Já existe um bloqueio ativo nesse período."
            });
        }

        // 8. Cadastrar bloqueio
        const sql = `
            INSERT INTO bloqueios_agenda (
                medico_id,
                data_hora_inicio,
                data_hora_fim,
                motivo,
                criado_por
            )
            VALUES (?, ?, ?, ?, ?)
        `;

        const [resultado] = await db.query(sql, [
            medicoId,
            data_hora_inicio,
            data_hora_fim,
            motivo.trim(),
            usuario.id
        ]);

        return res.status(201).json({
            mensagem: "Bloqueio de agenda criado com sucesso!",
            id_bloqueio: resultado.insertId,
            medico_id: medicoId,
            data_hora_inicio,
            data_hora_fim,
            motivo: motivo.trim(),
            criado_por: usuario.id
        });

    } catch (error) {
        console.error("Erro ao cadastrar bloqueio:", error);

        return res.status(500).json({
            erro: "Erro interno ao cadastrar bloqueio de agenda."
        });
    }
});



router.put("/:id", autenticarToken, async (req, res) => {
    try {
        const { id } = req.params;
        const usuario = req.usuario;

        // 1. Validar ID do bloqueio
        if (!Number.isInteger(Number(id)) || Number(id) <= 0) {
            return res.status(400).json({
                erro: "Informe um ID de bloqueio válido."
            });
        }

        // 2. Receber os dados
        const {
            id_medico,
            data_hora_inicio,
            data_hora_fim,
            motivo
        } = req.body;

        if (
            !data_hora_inicio ||
            !data_hora_fim ||
            typeof motivo !== "string" ||
            !motivo.trim()
        ) {
            return res.status(400).json({
                erro: "Informe a data inicial, data final e o motivo do bloqueio."
            });
        }

        // 3. Validar formato das datas
        const formatoData = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/;

        if (
            !formatoData.test(data_hora_inicio) ||
            !formatoData.test(data_hora_fim)
        ) {
            return res.status(400).json({
                erro: "Formato de data inválido. Utilize YYYY-MM-DD HH:mm:ss."
            });
        }

        // 4. Validar período
        const inicio = new Date(data_hora_inicio.replace(" ", "T"));
        const fim = new Date(data_hora_fim.replace(" ", "T"));

        if (
            Number.isNaN(inicio.getTime()) ||
            Number.isNaN(fim.getTime()) ||
            inicio >= fim
        ) {
            return res.status(400).json({
                erro: "O período informado é inválido. A data inicial deve ser anterior à final."
            });
        }

        // 5. Identificar o médico responsável
        let medicoId;

        if (usuario.tipo === "admin") {

            if (!Number.isInteger(Number(id_medico)) || Number(id_medico) <= 0) {
                return res.status(400).json({
                    erro: "Informe um ID de médico válido."
                });
            }

            medicoId = Number(id_medico);

        } else if (usuario.tipo === "medico") {

            const sqlProprioMedico = `
                SELECT id
                FROM medicos
                WHERE usuario_id = ?
            `;

            const [medicoLogado] = await db.query(
                sqlProprioMedico,
                [usuario.id]
            );

            if (medicoLogado.length === 0) {
                return res.status(404).json({
                    erro: "Cadastro médico não encontrado."
                });
            }

            medicoId = medicoLogado[0].id;

        } else {
            return res.status(403).json({
                erro: "Você não tem permissão para editar bloqueios de agenda."
            });
        }

        // 6. Verificar se o bloqueio existe e pertence ao médico
        const sqlExistente = `
            SELECT id
            FROM bloqueios_agenda
            WHERE id = ?
            AND medico_id = ?
            AND ativo = TRUE
        `;

        const [bloqueioExistente] = await db.query(
            sqlExistente,
            [id, medicoId]
        );

        if (bloqueioExistente.length === 0) {
            return res.status(404).json({
                erro: "Bloqueio de agenda não encontrado ou sem permissão para editá-lo."
            });
        }

        // 7. Verificar conflitos com outros bloqueios
        const sqlConflito = `
            SELECT id
            FROM bloqueios_agenda
            WHERE medico_id = ?
            AND id != ?
            AND ativo = TRUE
            AND data_hora_inicio < ?
            AND data_hora_fim > ?
        `;

        const [conflitos] = await db.query(
            sqlConflito,
            [
                medicoId,
                id,
                data_hora_fim,
                data_hora_inicio
            ]
        );

        if (conflitos.length > 0) {
            return res.status(409).json({
                erro: "Já existe outro bloqueio ativo nesse período."
            });
        }

        // 8. Atualizar bloqueio
        const sql = `
            UPDATE bloqueios_agenda
            SET
                data_hora_inicio = ?,
                data_hora_fim = ?,
                motivo = ?
            WHERE id = ?
            AND medico_id = ?
            AND ativo = TRUE
        `;

        const [resultado] = await db.query(sql, [
            data_hora_inicio,
            data_hora_fim,
            motivo.trim(),
            id,
            medicoId
        ]);

        if (resultado.affectedRows === 0) {
            return res.status(404).json({
                erro: "Não foi possível atualizar o bloqueio."
            });
        }

        return res.status(200).json({
            mensagem: "Bloqueio de agenda atualizado com sucesso!",
            id_bloqueio: Number(id),
            medico_id: medicoId,
            data_hora_inicio,
            data_hora_fim,
            motivo: motivo.trim()
        });

    } catch (error) {
        console.error("Erro ao editar bloqueio:", error);

        return res.status(500).json({
            erro: "Erro interno ao editar bloqueio de agenda."
        });
    }
});



router.patch("/:id/status", autenticarToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { ativo } = req.body;
        const usuario = req.usuario;

        // 1. Validar ID
        if (!Number.isInteger(Number(id)) || Number(id) <= 0) {
            return res.status(400).json({
                erro: "Informe um ID de bloqueio válido."
            });
        }

        // 2. Validar status recebido
        if (typeof ativo !== "boolean") {
            return res.status(400).json({
                erro: "Informe um status válido (true ou false)."
            });
        }

        // 3. Identificar o médico responsável
        let medicoId;

        if (usuario.tipo === "admin") {

            // Administrador pode gerenciar qualquer bloqueio
            const sqlBloqueio = `
                SELECT medico_id
                FROM bloqueios_agenda
                WHERE id = ?
            `;

            const [bloqueios] = await db.query(sqlBloqueio, [id]);

            if (bloqueios.length === 0) {
                return res.status(404).json({
                    erro: "Bloqueio de agenda não encontrado."
                });
            }

            medicoId = bloqueios[0].medico_id;

        } else if (usuario.tipo === "medico") {

            // Médico só pode gerenciar seus próprios bloqueios
            const sqlProprioMedico = `
                SELECT id
                FROM medicos
                WHERE usuario_id = ?
            `;

            const [medicoLogado] = await db.query(
                sqlProprioMedico,
                [usuario.id]
            );

            if (medicoLogado.length === 0) {
                return res.status(404).json({
                    erro: "Cadastro médico não encontrado."
                });
            }

            medicoId = medicoLogado[0].id;

        } else {
            return res.status(403).json({
                erro: "Você não tem permissão para alterar o status deste bloqueio."
            });
        }

        // 4. Verificar se o bloqueio pertence ao médico
        const sqlExistente = `
            SELECT id, ativo
            FROM bloqueios_agenda
            WHERE id = ?
            AND medico_id = ?
        `;

        const [bloqueio] = await db.query(
            sqlExistente,
            [id, medicoId]
        );

        if (bloqueio.length === 0) {
            return res.status(404).json({
                erro: "Bloqueio de agenda não encontrado ou sem permissão."
            });
        }

        // 5. Verificar se o status já é o desejado
        if (Boolean(bloqueio[0].ativo) === ativo) {
            return res.status(400).json({
                erro: ativo
                    ? "Este bloqueio já está ativo."
                    : "Este bloqueio já está inativo."
            });
        }

        // 6. Atualizar status
        const sql = `
            UPDATE bloqueios_agenda
            SET ativo = ?
            WHERE id = ?
            AND medico_id = ?
        `;

        await db.query(sql, [ativo, id, medicoId]);

        return res.status(200).json({
            mensagem: ativo
                ? "Bloqueio de agenda ativado com sucesso!"
                : "Bloqueio de agenda desativado com sucesso!",
            id_bloqueio: Number(id),
            medico_id: medicoId,
            ativo
        });

    } catch (error) {
        console.error("Erro ao alterar status do bloqueio:", error);

        return res.status(500).json({
            erro: "Erro interno ao alterar status do bloqueio."
        });
    }
});



export default router;
