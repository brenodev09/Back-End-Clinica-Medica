import express from "express";
import db from "../database.js";
import { autenticarToken } from "../middlewares/autenticacao.js";
import { apenasAdmin } from "../middlewares/autorizacao.js";

const router = express.Router();

router.get("/resumo", autenticarToken, apenasAdmin, async (req, res) => {
    try {
        const [[resumo]] = await db.query(`
            SELECT
                COUNT(CASE
                    WHEN status IN ('pendente', 'agendado')
                     AND data_hora_inicio >= CURRENT_DATE()
                     AND data_hora_inicio < CURRENT_DATE() + INTERVAL 1 DAY
                    THEN 1
                END) AS consultasHoje,
                COUNT(CASE WHEN status = 'pendente' THEN 1 END) AS consultasPendentes,
                (
                    SELECT COUNT(*)
                    FROM medicos m
                    INNER JOIN usuarios u ON u.id = m.usuario_id
                    WHERE u.tipo = 'medico' AND u.ativo = TRUE
                ) AS medicosAtivos,
                (
                    SELECT COUNT(*)
                    FROM usuarios
                    WHERE tipo = 'paciente' AND ativo = TRUE
                ) AS pacientesCadastrados
            FROM agendamentos
        `);

        return res.status(200).json(resumo);
    } catch (error) {
        console.error("Erro ao consultar o resumo do dashboard:", error);
        return res.status(500).json({ erro: "Erro interno ao consultar o resumo do dashboard." });
    }
});

export default router;
