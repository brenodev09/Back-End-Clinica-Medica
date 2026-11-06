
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
                a.observacoes,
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


export default router;
