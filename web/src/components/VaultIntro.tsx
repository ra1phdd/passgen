import React from 'react'
import { Plus } from 'lucide-react'
import { Button } from './Button'

interface VaultIntroProps {
  onCreatePassword: () => void
}

export function VaultIntro({ onCreatePassword }: VaultIntroProps) {
  return (
    <div className="intro">
      <div>
        <h1>
          Пароли <em>по требованию</em>
        </h1>
        <p>
          Связки хранятся зашифрованными. Сам пароль появляется только после генерации.
        </p>
      </div>
      <Button variant="primary" className="create-button" onClick={onCreatePassword}>
        <Plus size={17} />
        Создать пароль
      </Button>
    </div>
  )
}
