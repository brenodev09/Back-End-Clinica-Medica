import multer from "multer"
import path from "path"
import fs from "fs"
import { fileURLToPath } from "url"

const raizProjeto = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    ".."
)

export const pastaUsuarios = path.join(
    raizProjeto,
    "uploads",
    "usuarios"
)

export const pastaMedicos = path.join(
    raizProjeto,
    "uploads",
    "medicos"
)

export const pastaEspecialidades = path.join(
    raizProjeto,
    "uploads",
    "especialidades"
)



fs.mkdirSync(pastaUsuarios, { recursive: true })
fs.mkdirSync(pastaMedicos, { recursive: true })
fs.mkdirSync(pastaEspecialidades, { recursive: true })


const storage = multer.diskStorage({
    destination: (req, file, cb) => {

        const tipo = req.body.tipoUpload

         if (tipo === "especialidade") {
        return cb(null, pastaEspecialidades)
    }

        if (tipo === "medico") {
            return cb(null, pastaMedicos)
        }

        cb(null, pastaUsuarios)
    },

    filename: (req, file, cb) => {

        const timestamp = Date.now()

        const extensao = path
            .extname(file.originalname)
            .toLowerCase()

        const nome = path
            .basename(file.originalname, extensao)
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-zA-Z0-9_-]/g, "-")
            .replace(/-+/g, "-")
            .replace(/^-|-$/g, "")

        const nomeArquivo =
            `${timestamp}-${nome || "imagem"}${extensao}`

        cb(null, nomeArquivo)
    }
})

const fileFilter = (req, file, cb) => {

    const tiposPermitidos = [
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp"
    ]

    if (tiposPermitidos.includes(file.mimetype)) {
        cb(null, true)
    } else {
        cb(new Error("Formato de arquivo inválido"))
    }
}

const upload = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: 5 * 1024 * 1024
    }
})

export default upload