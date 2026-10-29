
import express from "express";
import db from "../database.js";
import { autenticarToken } from "../middlewares/autenticacao.js";

const router = express.Router();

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

export default router;
